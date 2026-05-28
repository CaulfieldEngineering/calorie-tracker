-- ===========================================================================
-- Devnote #120 Phase C — enable RLS + owner_only policies.
--
-- Live-app impact: NONE.
--   The api/_lib/supabase.ts adapter uses the service_role JWT for every
--   request. service_role bypasses RLS by design, so existing GET/POST/
--   PATCH/DELETE traffic continues to work exactly as before. Phase D
--   will switch the adapter to per-request user JWTs at which point RLS
--   starts actually filtering rows for non-service-role callers.
--
-- Idempotent: every statement is wrapped in IF (NOT) EXISTS or
-- DROP-then-CREATE so re-running the file is a no-op.
--
-- Service-role keeps full access. RLS only restricts the anon and
-- authenticated roles.
-- ===========================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Enable Row Level Security on the per-user tables.
--    Idempotent: ENABLE on an already-enabled table is a no-op.
-- ---------------------------------------------------------------------------

ALTER TABLE "FoodEntries"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ChatHistory"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DevNotes"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Meals"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_preferences  ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 2. Owner-only policies.
--    DROP-then-CREATE so re-runs replace with the current definition rather
--    than erroring on duplicate name.
--
--    USING       — filters rows a caller can SEE / UPDATE / DELETE.
--    WITH CHECK  — gates rows a caller can INSERT / UPDATE-into.
--
--    Both reference auth.uid() (Supabase's helper that returns the JWT's
--    sub claim, or NULL for anon). Service_role bypasses both.
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "owner_only" ON "FoodEntries";
CREATE POLICY "owner_only" ON "FoodEntries"
  FOR ALL
  USING      (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "owner_only" ON "ChatHistory";
CREATE POLICY "owner_only" ON "ChatHistory"
  FOR ALL
  USING      (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "owner_only" ON "DevNotes";
CREATE POLICY "owner_only" ON "DevNotes"
  FOR ALL
  USING      (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "owner_only" ON "Meals";
CREATE POLICY "owner_only" ON "Meals"
  FOR ALL
  USING      (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "owner_only" ON user_preferences;
CREATE POLICY "owner_only" ON user_preferences
  FOR ALL
  USING      (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

COMMIT;
