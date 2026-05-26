'use strict';

// ── Supabase client (shared across the whole app) ────────────────────────────
// Initialises a single Supabase client and exposes it as window.sb so every
// other module (auth.js, future data-sync modules) reuses the same connection.
//
// Loaded BEFORE all other Dynasty scripts in dashboard.html.
// Requires the Supabase JS UMD bundle (window.supabase.createClient) to be
// loaded first via a <script> tag from jsDelivr.
//
// The publishable key below is safe to ship in client code — it's restricted
// to the operations the project's Row Level Security policies allow.

(function initSupabaseClient() {
  const SUPABASE_URL              = 'https://zyatljblvcfobnincbym.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY  = 'sb_publishable_M_iyKQgi26FjmG1VKUZdYQ_Ezw1-fWc';

  if (typeof window === 'undefined') return;

  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    console.warn('[supabase-client] supabase-js library not loaded — auth + sync disabled.');
    window.sb = null;
    return;
  }

  window.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession:     true,    // keep the session in localStorage so refresh stays logged in
      autoRefreshToken:   true,    // silently refresh the access token before it expires
      detectSessionInUrl: true,    // parse the #access_token=… fragment from the magic-link redirect
      flowType:           'pkce',  // PKCE flow — more secure than the implicit flow
    },
  });
})();
