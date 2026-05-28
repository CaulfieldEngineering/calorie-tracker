-- ===========================================================================
-- Devnote #120 Phase B — add user_id to per-user tables + backfill Joe's UUID.
--
-- Idempotent: every statement is guarded with IF NOT EXISTS or a DO $$ block
-- that checks pg_constraint / pg_attribute, so re-running the file is a no-op.
--
-- The runner script substitutes the literal token __JOE_UID__ with the UUID
-- read from data/joe-uid.txt before executing. Validate UUID shape in the
-- runner, NOT here — by the time Postgres sees this file the value is
-- inlined.
--
-- IMPORTANT — TRANSITIONAL COLUMN DEFAULTS (read before adding any 2nd user)
--
--   user_id on the four migrated tables is set to NOT NULL AND given a
--   DEFAULT of Joe's UUID. The default exists so the live API adapter
--   (api/_lib/supabase.ts) — which currently does not stamp user_id on
--   INSERT — keeps working without code changes during Phase B.
--
--   This DEFAULT MUST BE DROPPED in Phase E or F BEFORE any second user
--   signs up. Otherwise, an INSERT from a pre-Phase-D PWA tab (a stale
--   client that still hits the no-auth fallback path) would silently stamp
--   that row with Joe's UUID — i.e. land another user's data in Joe's
--   account.
--
--   The drop is:
--       ALTER TABLE "FoodEntries" ALTER COLUMN user_id DROP DEFAULT;
--       (and the same on ChatHistory, DevNotes, Meals)
--
--   See docs/roadmap-multi-user.md for the broader rollout sequence.
--
-- ===========================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. ADD COLUMN user_id (nullable) on every per-user table.
-- ---------------------------------------------------------------------------

ALTER TABLE "FoodEntries"  ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE "ChatHistory"  ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE "DevNotes"     ADD COLUMN IF NOT EXISTS user_id uuid;
ALTER TABLE "Meals"        ADD COLUMN IF NOT EXISTS user_id uuid;

-- ---------------------------------------------------------------------------
-- 2. Backfill every existing row to Joe's UUID.
--    Naturally idempotent — once user_id is non-NULL, the WHERE clause
--    matches nothing on re-runs.
-- ---------------------------------------------------------------------------

UPDATE "FoodEntries"  SET user_id = '__JOE_UID__' WHERE user_id IS NULL;
UPDATE "ChatHistory"  SET user_id = '__JOE_UID__' WHERE user_id IS NULL;
UPDATE "DevNotes"     SET user_id = '__JOE_UID__' WHERE user_id IS NULL;
UPDATE "Meals"        SET user_id = '__JOE_UID__' WHERE user_id IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Set the transitional DEFAULT (= Joe's UUID).
--    See header comment for why this is required and when to drop it.
-- ---------------------------------------------------------------------------

ALTER TABLE "FoodEntries"  ALTER COLUMN user_id SET DEFAULT '__JOE_UID__';
ALTER TABLE "ChatHistory"  ALTER COLUMN user_id SET DEFAULT '__JOE_UID__';
ALTER TABLE "DevNotes"     ALTER COLUMN user_id SET DEFAULT '__JOE_UID__';
ALTER TABLE "Meals"        ALTER COLUMN user_id SET DEFAULT '__JOE_UID__';

-- ---------------------------------------------------------------------------
-- 4. Flip user_id to NOT NULL.
--    Safe now because (a) every existing row is backfilled and (b) the
--    DEFAULT in step 3 covers any future INSERT that omits user_id.
-- ---------------------------------------------------------------------------

ALTER TABLE "FoodEntries"  ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE "ChatHistory"  ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE "DevNotes"     ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE "Meals"        ALTER COLUMN user_id SET NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. Add foreign keys to auth.users(id) with ON DELETE CASCADE.
--    Wrapped in DO blocks because ALTER TABLE … ADD CONSTRAINT has no
--    IF NOT EXISTS form in Postgres.
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'FoodEntries_user_id_fkey'
  ) THEN
    ALTER TABLE "FoodEntries"
      ADD CONSTRAINT "FoodEntries_user_id_fkey"
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ChatHistory_user_id_fkey'
  ) THEN
    ALTER TABLE "ChatHistory"
      ADD CONSTRAINT "ChatHistory_user_id_fkey"
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'DevNotes_user_id_fkey'
  ) THEN
    ALTER TABLE "DevNotes"
      ADD CONSTRAINT "DevNotes_user_id_fkey"
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Meals_user_id_fkey'
  ) THEN
    ALTER TABLE "Meals"
      ADD CONSTRAINT "Meals_user_id_fkey"
      FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Indexes on user_id (for fast per-user reads once RLS lands).
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_food_entries_user_id  ON "FoodEntries"(user_id);
CREATE INDEX IF NOT EXISTS idx_chat_history_user_id  ON "ChatHistory"(user_id);
CREATE INDEX IF NOT EXISTS idx_dev_notes_user_id     ON "DevNotes"(user_id);
CREATE INDEX IF NOT EXISTS idx_meals_user_id         ON "Meals"(user_id);

-- ---------------------------------------------------------------------------
-- 7. NEW table: user_preferences (per-user daily targets etc).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id        uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  daily_calories integer     NOT NULL DEFAULT 2000,
  daily_protein  integer     NOT NULL DEFAULT 150,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Index in case we later query "find users who have set non-default goals"
-- type admin views; cheap and idempotent.
CREATE INDEX IF NOT EXISTS idx_user_preferences_user_id ON user_preferences(user_id);

-- ---------------------------------------------------------------------------
-- 8. Seed Joe's preferences row with his current Settings values.
--    daily_calories=1700, daily_protein=160 per the Phase B brief.
--    ON CONFLICT keeps re-runs idempotent.
-- ---------------------------------------------------------------------------

INSERT INTO user_preferences (user_id, daily_calories, daily_protein)
VALUES ('__JOE_UID__', 1700, 160)
ON CONFLICT (user_id) DO NOTHING;

COMMIT;
