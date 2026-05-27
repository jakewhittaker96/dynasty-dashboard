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

  // ════════════════════════════════════════════════════════════════════════
  // PER-USER CACHE SAFETY (privacy fix — prevents cross-account data leak)
  // ════════════════════════════════════════════════════════════════════════
  // Rules enforced here:
  //   1. localStorage business-data keys are NAMESPACED per user (`base:UID`).
  //   2. The current effective UID is held in sessionStorage (per-tab) and
  //      set ONLY by Supabase auth events. PIN unlock does NOT mint a UID.
  //   3. With no UID, namespaced reads return null → data screens render
  //      empty. PIN-only sessions on a browser without a Supabase session
  //      therefore see no cached business data — by design.
  //   4. On logout / no-session-detected / user-switch we wipe every base
  //      key AND every `base:*` namespaced variant. Cloud re-populates on
  //      next sign-in for the rightful user.
  //   5. RLS in Postgres is untouched — this is purely client-side.

  const CURRENT_UID_KEY     = 'dynasty-current-uid';   // sessionStorage (per-tab)
  const LEGACY_OWNER_KEY    = 'dynastyDataOwner';      // previous fix, now redundant
  // Every localStorage key that stores PER-USER business data. Wiped on
  // logout and whenever no authenticated session is detected. NOT included:
  // dynasty-pin, dynasty-portal-pin, dynasty-anthropic-key, dynasty-biz-filter,
  // and Supabase SDK keys (sb-*) — those are browser-config, not user data.
  const CACHE_BASE_KEYS = [
    // Already cloud-synced (Chunk 3a/3b)
    'dynastyRunningCosts',
    'dynastySmartQuoteRates',
    'dynastyCrewRates',
    'dynastyQuoteLog',
    'dynastyMaterialsMarkup',
    // Per-user business data not yet cloud-synced — wipe-only protection
    'dynastyJobs',
    'dynastyClients',
    'dynasty-my-rates',
    'dynasty-quote-counter',
    'dynasty-chase-log',
    'dynasty-business-profile',
    'dynasty-brick-prices',
    'dynasty-safety',
    'dynasty-sched-crew',
    'dynasty-sched-jobs',
    'dynasty-subbies',
    'dynasty-weekly-wages',
    'dynasty-resolved-problems',
    'dynasty-completed-sites',
    'xeroToken',
  ];

  function getCurrentUid() {
    try { return sessionStorage.getItem(CURRENT_UID_KEY); } catch (_) { return null; }
  }

  function wipeNamespacedFor(uid) {
    if (!uid) return;
    CACHE_BASE_KEYS.forEach(base => {
      try { localStorage.removeItem(`${base}:${uid}`); } catch (_) {}
    });
  }

  // Wipe every per-user business key — both base (legacy non-namespaced) AND
  // every `base:*` variant for any user. Used on signOut and on every page
  // load where no Supabase session is detected.
  function wipeAllBusinessCache() {
    const toRemove = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const matches = CACHE_BASE_KEYS.some(base => k === base || k.startsWith(base + ':'));
        if (matches) toRemove.push(k);
      }
    } catch (_) {}
    toRemove.forEach(k => { try { localStorage.removeItem(k); } catch (_) {} });
    try { localStorage.removeItem(LEGACY_OWNER_KEY); } catch (_) {}
  }

  function setCurrentUid(uid) {
    const old = getCurrentUid();
    if (uid) {
      if (old && old !== uid) {
        // User changed in this tab — wipe outgoing user's cache before claiming.
        wipeNamespacedFor(old);
        console.info('[auth] user changed in tab — wiped previous uid cache');
      }
      // ALWAYS wipe non-namespaced base keys when claiming a uid. They're
      // orphan legacy data (pre-namespacing era) with no owner stamp — they
      // could belong to any prior user on this browser. After the full
      // namespacing rollout, no module writes to base keys, so wiping them
      // doesn't lose anything the current user needs.
      CACHE_BASE_KEYS.forEach(base => {
        try { localStorage.removeItem(base); } catch (_) {}
      });
      try { sessionStorage.setItem(CURRENT_UID_KEY, uid); } catch (_) {}
    } else {
      // Logging out / no session — wipe everything stored for the prior uid
      // AND any legacy non-namespaced keys, so PIN-only sessions on this tab
      // (and any subsequent user) see nothing.
      if (old) wipeNamespacedFor(old);
      wipeAllBusinessCache();
      try { sessionStorage.removeItem(CURRENT_UID_KEY); } catch (_) {}
    }
  }

  // Public hooks — data modules use these to namespace their reads/writes,
  // and the logout button uses dynastyWipeCache for the PIN-fallback path.
  window.dynastyGetUid    = getCurrentUid;
  window.dynastyWipeCache = function() { setCurrentUid(null); };

  // ── Mark the app as logged-in (piggy-backing on the existing PIN flag) ─────
  function markLoggedIn(session) {
    sessionStorage.setItem(AUTH_KEY, '1');
    sessionStorage.setItem(MODE_KEY, 'full');
    if (session?.user?.email) {
      sessionStorage.setItem(EMAIL_KEY, session.user.email);
    }
    // FIRST: claim/refresh cache ownership for this user. setCurrentUid
    // wipes prior uid's namespaced cache if there's a switch, so subsequent
    // data-module reads see only this user's data (or empty, until cloud
    // sync repopulates). MUST happen before any data module reads the cache,
    // hence the synchronous call here.
    if (session?.user?.id) setCurrentUid(session.user.id);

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
    // Privacy-critical: wipe ALL per-user business cache before reload.
    // Without this the next person on this browser (PIN unlock, new login,
    // or someone who never logs in but knows the URL) would see whatever
    // was cached locally.
    setCurrentUid(null);   // wipes namespaced + base business keys + sessionStorage uid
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
      if (session) {
        markLoggedIn(session);
      } else {
        // No Supabase session — DEFENSIVE wipe. Covers the bug where a
        // browser with stale cache (and no current auth) was showing the
        // previous owner's data. Cache stays empty until a real Supabase
        // session is established.
        setCurrentUid(null);
      }
    } catch (err) {
      console.warn('[auth] getSession failed:', err);
      // Fail closed — treat as no-session so we don't leak cached data.
      setCurrentUid(null);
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
