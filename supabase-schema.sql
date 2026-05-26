-- ════════════════════════════════════════════════════════════════════════════
-- Dynasty OS — Supabase schema (Chunk 2)
-- ────────────────────────────────────────────────────────────────────────────
-- HOW TO APPLY:
--   1. Open https://supabase.com/dashboard/project/zyatljblvcfobnincbym
--   2. Sidebar → SQL Editor → "New query"
--   3. Paste THIS ENTIRE FILE → Run.
--   4. Verify in Sidebar → Table Editor: you should see 5 tables under "public"
--      (profiles, running_costs, quote_rates, quotes, clients) each with the
--      "RLS enabled" lock icon.
--
-- SAFE TO RE-RUN: every statement uses IF NOT EXISTS / CREATE OR REPLACE /
-- DROP-then-CREATE. Re-running won't drop your data.
--
-- DESIGN PRINCIPLE — TRADE-AWARE:
--   • profiles.trade_type is a plain text column with a default of 'bricklayer'.
--     A plumber's profile is just a different value, no schema change.
--   • All trade-specific data (rate sheets, quote line items, running-cost
--     categories) lives in jsonb columns. A plumber's quote can carry totally
--     different keys without touching the table structure.
--   • Only universally-shared concepts get their own columns (user_id,
--     created_at, method, name/email/phone).
-- ════════════════════════════════════════════════════════════════════════════


-- ────────────────────────────────────────────────────────────────────────────
-- 1. profiles — one row per user. Created automatically by the trigger below
--    when a new user signs up.
-- ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.profiles (
  id            uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email         text,
  business_name text,
  trade_type    text NOT NULL DEFAULT 'bricklayer',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);


-- ────────────────────────────────────────────────────────────────────────────
-- 2. running_costs — one row per user, mirrors the localStorage
--    dynastyRunningCosts blob. Generic jsonb so future trades can vary.
-- ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.running_costs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  data       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);


-- ────────────────────────────────────────────────────────────────────────────
-- 3. quote_rates — one row per user, mirrors localStorage
--    dynastySmartQuoteRates (in `rates`) + dynastyCrewRates (in `crew`).
-- ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.quote_rates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  rates      jsonb NOT NULL DEFAULT '{}'::jsonb,
  crew       jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);


-- ────────────────────────────────────────────────────────────────────────────
-- 4. quotes — append-only log, one row per generated quote.
--    `method` covers the current trio ('brick', 'hourly', 'crew') and any
--    future trade-specific methods. `quote_data` holds the full snapshot.
-- ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.quotes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  method     text NOT NULL,
  quote_data jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS quotes_user_created_idx
  ON public.quotes (user_id, created_at DESC);


-- ────────────────────────────────────────────────────────────────────────────
-- 5. clients — the user's contacts (for future invoice-chase / quote sending).
--    Universal across trades.
-- ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.clients (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  email      text,
  phone      text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clients_user_idx ON public.clients (user_id);


-- ════════════════════════════════════════════════════════════════════════════
-- updated_at auto-touch trigger (reused on the tables that have it)
-- ════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS profiles_updated_at      ON public.profiles;
CREATE TRIGGER profiles_updated_at      BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS running_costs_updated_at ON public.running_costs;
CREATE TRIGGER running_costs_updated_at BEFORE UPDATE ON public.running_costs
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS quote_rates_updated_at   ON public.quote_rates;
CREATE TRIGGER quote_rates_updated_at   BEFORE UPDATE ON public.quote_rates
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


-- ════════════════════════════════════════════════════════════════════════════
-- Auto-create a profiles row when a new auth user signs up.
-- SECURITY DEFINER so the trigger can write to public.profiles regardless of
-- the signing-up user's session role (which doesn't exist yet at this point).
-- ════════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, trade_type)
  VALUES (NEW.id, NEW.email, 'bricklayer')
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();


-- ════════════════════════════════════════════════════════════════════════════
-- ROW LEVEL SECURITY — enable on every table, then add per-user policies.
-- A user can ONLY see and modify rows that belong to them. Non-negotiable.
-- ════════════════════════════════════════════════════════════════════════════
ALTER TABLE public.profiles      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.running_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quote_rates   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotes        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients       ENABLE ROW LEVEL SECURITY;


-- ── profiles policies (key is `id`, which equals auth.uid()) ───────────────
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own ON public.profiles
  FOR SELECT TO authenticated USING (id = auth.uid());

DROP POLICY IF EXISTS profiles_insert_own ON public.profiles;
CREATE POLICY profiles_insert_own ON public.profiles
  FOR INSERT TO authenticated WITH CHECK (id = auth.uid());

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());


-- ── running_costs policies ────────────────────────────────────────────────
DROP POLICY IF EXISTS running_costs_select_own ON public.running_costs;
CREATE POLICY running_costs_select_own ON public.running_costs
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS running_costs_insert_own ON public.running_costs;
CREATE POLICY running_costs_insert_own ON public.running_costs
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS running_costs_update_own ON public.running_costs;
CREATE POLICY running_costs_update_own ON public.running_costs
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS running_costs_delete_own ON public.running_costs;
CREATE POLICY running_costs_delete_own ON public.running_costs
  FOR DELETE TO authenticated USING (user_id = auth.uid());


-- ── quote_rates policies ──────────────────────────────────────────────────
DROP POLICY IF EXISTS quote_rates_select_own ON public.quote_rates;
CREATE POLICY quote_rates_select_own ON public.quote_rates
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS quote_rates_insert_own ON public.quote_rates;
CREATE POLICY quote_rates_insert_own ON public.quote_rates
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS quote_rates_update_own ON public.quote_rates;
CREATE POLICY quote_rates_update_own ON public.quote_rates
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS quote_rates_delete_own ON public.quote_rates;
CREATE POLICY quote_rates_delete_own ON public.quote_rates
  FOR DELETE TO authenticated USING (user_id = auth.uid());


-- ── quotes policies (append-only log; allow delete for user-managed cleanup) ─
DROP POLICY IF EXISTS quotes_select_own ON public.quotes;
CREATE POLICY quotes_select_own ON public.quotes
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS quotes_insert_own ON public.quotes;
CREATE POLICY quotes_insert_own ON public.quotes
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS quotes_update_own ON public.quotes;
CREATE POLICY quotes_update_own ON public.quotes
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS quotes_delete_own ON public.quotes;
CREATE POLICY quotes_delete_own ON public.quotes
  FOR DELETE TO authenticated USING (user_id = auth.uid());


-- ── clients policies ──────────────────────────────────────────────────────
DROP POLICY IF EXISTS clients_select_own ON public.clients;
CREATE POLICY clients_select_own ON public.clients
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS clients_insert_own ON public.clients;
CREATE POLICY clients_insert_own ON public.clients
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS clients_update_own ON public.clients;
CREATE POLICY clients_update_own ON public.clients
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS clients_delete_own ON public.clients;
CREATE POLICY clients_delete_own ON public.clients
  FOR DELETE TO authenticated USING (user_id = auth.uid());


-- ════════════════════════════════════════════════════════════════════════════
-- DONE. Verify in Table Editor that all 5 tables show "RLS enabled".
-- Test with:
--   SELECT * FROM public.profiles;
-- While logged in via your magic-link session you should see your single row.
-- Logged out you should see zero rows (RLS in action).
-- ════════════════════════════════════════════════════════════════════════════
