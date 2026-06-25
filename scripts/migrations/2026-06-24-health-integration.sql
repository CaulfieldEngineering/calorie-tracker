-- Apple Health integration — schema additions.
--
-- Adds:
--   1. FoodEntries."SyncedToHealthAt"  — marks rows already written to HealthKit
--   2. "WeightSamples"                 — body-mass pulled from Apple Health
--   3. "EnergyDaily"                   — active + basal kcal, one row per day
--   4. "HealthSyncLog"                 — per-direction sync audit trail
--
-- Follows the established per-user pattern (see phase-b / phase-c migrations):
-- user_id uuid NOT NULL, transitional DEFAULT of the owner's UUID so the
-- service-role API adapter keeps working without stamping user_id, FK to
-- auth.users with ON DELETE CASCADE, and an owner_only RLS policy
-- (service_role bypasses RLS).
--
-- HOW TO RUN: paste into Supabase Dashboard -> SQL Editor -> Run.
-- Idempotent: re-running is a no-op (IF NOT EXISTS / DROP-then-CREATE guards).
--
-- TRANSITIONAL DEFAULT: like the phase-b tables, the user_id DEFAULT below
-- must be dropped before a second user signs up (see docs/roadmap-multi-user.md).
-- The owner UUID is resolved at runtime from FoodEntries (single-user today),
-- so this file needs no manual substitution.

BEGIN;

DO $$
DECLARE
  owner_uid uuid;
BEGIN
  SELECT user_id INTO owner_uid FROM "FoodEntries" LIMIT 1;
  IF owner_uid IS NULL THEN
    RAISE EXCEPTION 'Could not resolve owner UUID from FoodEntries; aborting.';
  END IF;

  -- 1. FoodEntries push marker -------------------------------------------------
  ALTER TABLE "FoodEntries"
    ADD COLUMN IF NOT EXISTS "SyncedToHealthAt" timestamptz;

  -- 2. WeightSamples (bodyMass pulled from Apple Health) -----------------------
  CREATE TABLE IF NOT EXISTS "WeightSamples" (
    "Id"         bigserial PRIMARY KEY,
    user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    "Date"       timestamptz NOT NULL,   -- HealthKit sample start time
    "Weight_kg"  numeric NOT NULL,       -- canonical kg; UI converts to lb
    "Source"     text,                   -- HealthKit source name (e.g. "Withings")
    "HKUUID"     text,                   -- HealthKit sample UUID for idempotent upsert
    "CreatedAt"  timestamptz NOT NULL DEFAULT now()
  );
  EXECUTE format('ALTER TABLE "WeightSamples" ALTER COLUMN user_id SET DEFAULT %L', owner_uid);

  -- 3. EnergyDaily (active + basal kcal, one row per local day) ----------------
  CREATE TABLE IF NOT EXISTS "EnergyDaily" (
    "Id"          bigserial PRIMARY KEY,
    user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    "Day"         date NOT NULL,         -- local calendar day
    "ActiveKcal"  numeric,
    "BasalKcal"   numeric,
    "UpdatedAt"   timestamptz NOT NULL DEFAULT now()
  );
  EXECUTE format('ALTER TABLE "EnergyDaily" ALTER COLUMN user_id SET DEFAULT %L', owner_uid);

  -- 4. HealthSyncLog (audit) ---------------------------------------------------
  CREATE TABLE IF NOT EXISTS "HealthSyncLog" (
    "Id"          bigserial PRIMARY KEY,
    user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    "SyncedAt"    timestamptz NOT NULL DEFAULT now(),
    "Direction"   text NOT NULL,         -- 'push' | 'pull'
    "MetricType"  text NOT NULL,         -- 'nutrition' | 'weight' | 'energy'
    "Count"       integer NOT NULL DEFAULT 0,
    "Error"       text
  );
  EXECUTE format('ALTER TABLE "HealthSyncLog" ALTER COLUMN user_id SET DEFAULT %L', owner_uid);
END $$;

-- Indexes -------------------------------------------------------------------
-- Fast "find entries not yet written to HealthKit" sweep.
CREATE INDEX IF NOT EXISTS food_entries_unsynced_health_idx
  ON "FoodEntries" ("DateTime" DESC)
  WHERE "SyncedToHealthAt" IS NULL;

CREATE INDEX IF NOT EXISTS weight_samples_user_date_idx
  ON "WeightSamples" (user_id, "Date" DESC);
-- Idempotent upsert key for pulled weight samples (partial: manual entries
-- without an HKUUID are allowed and not deduped).
CREATE UNIQUE INDEX IF NOT EXISTS weight_samples_hkuuid_uniq
  ON "WeightSamples" (user_id, "HKUUID")
  WHERE "HKUUID" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS energy_daily_user_day_uniq
  ON "EnergyDaily" (user_id, "Day");

CREATE INDEX IF NOT EXISTS health_sync_log_user_synced_idx
  ON "HealthSyncLog" (user_id, "SyncedAt" DESC);

-- Row Level Security --------------------------------------------------------
ALTER TABLE "WeightSamples" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "EnergyDaily"   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HealthSyncLog" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owner_only" ON "WeightSamples";
CREATE POLICY "owner_only" ON "WeightSamples"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "owner_only" ON "EnergyDaily";
CREATE POLICY "owner_only" ON "EnergyDaily"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "owner_only" ON "HealthSyncLog";
CREATE POLICY "owner_only" ON "HealthSyncLog"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

COMMIT;
