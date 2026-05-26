'use strict';

// ── Supabase auth integration ────────────────────────────────────────────────
// CHUNK 1: connect Supabase + magic-link login gate.
// Nothing in this file touches data storage — every feature still reads/writes
// localStorage as before. This file only:
//   1. Wires the "Magic Link" tab in the login screen to signInWithOtp.
//   2. Detects an existing Supabase session on page load.
//   3. Detects the magic-link return (Supabase reads the URL fragment itself
//      when detectSessionInUrl is true; we listen to onAuthStateChange).
//   4. Marks the existing sessionStorage flag so the rest of the app (which
//      uses the same sessionStorage key for the PIN flow) unlocks normally.
//   5. Plays nicely with the PIN fallback — both auth paths stay available.

(function initSupabaseAuth() {
  if (!window.sb) {
    // supabase-js failed to load — log loudly so a dev notices, but let the
    // PIN fallback continue so the user can still get in.
    console.warn('[auth] Supabase client unavailable — magic-link login disabled, PIN still works.');
    return;
  }

  const AUTH_KEY     = 'dynasty-auth';   // shared with app.js's PIN flow
  const MODE_KEY     = 'dynasty-mode';
  const EMAIL_KEY    = 'dynasty-supabase-email';

  // DOM refs — all may not exist yet if this script runs before the body
  // parses; we re-fetch them when needed.
  const $ = (id) => document.getElementById(id);

  // ── localStorage cache-owner stamp (prevents data bleed across accounts) ─
  // Background: localStorage is per-BROWSER, not per-user. Without this stamp,
  // if User A is logged in on this Mac and User B later logs in on the same
  // Mac, B's "migrate-on-first-load" path would adopt A's cached data and
  // upload it under B's account. To stop that, every login stamps
  // localStorage with the current user's id; on user-switch we wipe the
  // Supabase-synced cache so B starts fresh from the cloud.
  //
  // RLS in Postgres is untouched — this is purely about the client-side cache.
  const DATA_OWNER_KEY = 'dynastyDataOwner';
  const CACHE_KEYS = [
    'dynastyRunningCosts',     // Chunk 3a — Running Costs
    'dynastySmartQuoteRates',  // Chunk 3b — Smart Quote rates sheet
    'dynastyCrewRates',        // Chunk 3b — Crew makeup
    'dynastyQuoteLog',         // Chunk 3b — Quote log (append-only)
  ];

  function ensureCacheOwnership(userId) {
    if (!userId) return;
    try {
      const owner = localStorage.getItem(DATA_OWNER_KEY);
      if (owner !== userId) {
        // Owner mismatch OR no stamp set yet → wipe the per-user cache so it
        // can't bleed into the new user's session.
        CACHE_KEYS.forEach(k => {
          try { localStorage.removeItem(k); } catch (_) {}
        });
        if (owner) console.info('[auth] cache owner changed — wiped per-user cache');
      }
      localStorage.setItem(DATA_OWNER_KEY, userId);
    } catch (_) { /* localStorage disabled — nothing to do */ }
  }

  // ── Mark the app as logged-in (piggy-backing on the existing PIN flag) ─────
  function markLoggedIn(session) {
    sessionStorage.setItem(AUTH_KEY, '1');
    sessionStorage.setItem(MODE_KEY, 'full');
    if (session?.user?.email) {
      sessionStorage.setItem(EMAIL_KEY, session.user.email);
    }
    // FIRST: claim/refresh ownership of the local cache (wipes if a different
    // user previously had it). MUST happen before any data module's
    // syncFromSupabase reads localStorage, so we're synchronous here.
    if (session?.user?.id) ensureCacheOwnership(session.user.id);

    const loginScreen = $('loginScreen');
    const dashboard   = $('dashboardRoot');
    if (loginScreen) loginScreen.style.display = 'none';
    if (dashboard)   dashboard.hidden = false;
    // Safety net — the DB trigger on auth.users creates the profile row at
    // signup. This upsert is for users who existed BEFORE the trigger was
    // applied (i.e. accounts created in Chunk 1 before the SQL was run).
    // Idempotent: ignoreDuplicates means no-op when the row already exists.
    ensureProfile(session);
  }

  async function ensureProfile(session) {
    if (!session?.user?.id || !window.sb) return;
    try {
      await window.sb
        .from('profiles')
        .upsert(
          { id: session.user.id, email: session.user.email || null },
          { onConflict: 'id', ignoreDuplicates: true }
        );
    } catch (err) {
      // Quietly log — every feature still reads/writes localStorage in this
      // chunk, so a profile-row hiccup doesn't break anything user-facing.
      console.warn('[auth] ensureProfile upsert failed:', err?.message || err);
    }
  }

  function markLoggedOut() {
    // Clear our own keys + the shared PIN keys. Reload so all in-memory
    // module state (charts, jobs cache, etc.) is rebuilt cleanly against
    // the login screen.
    sessionStorage.removeItem(AUTH_KEY);
    sessionStorage.removeItem(MODE_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
    sessionStorage.removeItem('dynasty-client-uuid');
    window.location.reload();
  }

  // ── On load: if a session already exists, unlock the dashboard ─────────────
  (async function detectExistingSession() {
    try {
      const { data: { session } } = await window.sb.auth.getSession();
      if (session) markLoggedIn(session);
    } catch (err) {
      console.warn('[auth] getSession failed:', err);
    }
  })();

  // ── Listen for sign-in (e.g. magic-link return) and sign-out events ────────
  window.sb.auth.onAuthStateChange((event, session) => {
    if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session) {
      markLoggedIn(session);
      // After a magic-link redirect, Supabase has populated location.hash with
      // the access token. Strip it so the URL stays clean.
      if (window.location.hash && window.location.hash.includes('access_token')) {
        history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    } else if (event === 'SIGNED_OUT') {
      markLoggedOut();
    }
  });

  // ── Wire up the magic-link form when DOM is ready ─────────────────────────
  function wireMagicLinkForm() {
    const emailInp = $('magicLinkEmail');
    const sendBtn  = $('magicLinkBtn');
    const msgEl    = $('magicLinkMsg');
    if (!emailInp || !sendBtn || !msgEl) return;

    function setMessage(text, kind) {
      msgEl.textContent = text;
      msgEl.className = 'login-msg login-msg--' + (kind || 'info');
      msgEl.hidden = false;
    }

    async function send() {
      const email = (emailInp.value || '').trim();
      if (!email || !/.+@.+\..+/.test(email)) {
        setMessage('Enter a valid email address.', 'error');
        emailInp.focus();
        return;
      }

      const origBtnText = sendBtn.textContent;
      sendBtn.disabled = true;
      sendBtn.textContent = 'Sending…';
      msgEl.hidden = true;

      try {
        // Send the user back to whichever URL they're already on (so it works
        // locally, on Netlify, and on dynastyos.com.au without code changes —
        // the project's Supabase Auth settings must still allowlist each URL).
        const redirectTo = window.location.origin + window.location.pathname;
        const { error } = await window.sb.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: redirectTo },
        });
        if (error) throw error;
        setMessage("Check your email — we've sent you a login link. Open it on this device to sign in.", 'success');
        emailInp.value = '';
      } catch (err) {
        setMessage(err?.message || 'Failed to send link. Try again.', 'error');
      } finally {
        sendBtn.disabled = false;
        sendBtn.textContent = origBtnText;
      }
    }

    sendBtn.addEventListener('click', send);
    emailInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireMagicLinkForm);
  } else {
    wireMagicLinkForm();
  }

  // ── Expose a public signOut hook for the logout button in app.js ──────────
  window.dynastySignOut = async function dynastySignOut() {
    try { await window.sb.auth.signOut(); } catch (_) { /* fall through */ }
    markLoggedOut();
  };
})();
