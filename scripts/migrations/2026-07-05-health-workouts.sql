-- Apple Health workouts — discrete HKWorkout samples contributing to Active
-- energy, with per-workout ignore state (Diary Activity section).
--
-- STATUS: [draft] — not yet applied to Supabase. Until this runs (and the
-- Phase-4 sync writes to it), the Diary Activity section reads workouts live
-- from HealthKit on-device and persists the ignore flag in localStorage.
-- Once applied, the ignore flag moves to HealthWorkouts.ignored.
--
-- HOW TO RUN: paste into Supabase Dashboard -> SQL Editor -> Run. Idempotent.
-- Follows the established per-user pattern (see 2026-06-24-health-integration):
-- user_id NOT NULL with a transitional DEFAULT of the owner's UUID, FK to
-- auth.users, owner_only RLS. Drop the DEFAULT before a second user signs up.

BEGIN;

DO $$
DECLARE
  owner_uid uuid;
BEGIN
  SELECT user_id INTO owner_uid FROM "FoodEntries" LIMIT 1;
  IF owner_uid IS NULL THEN
    RAISE EXCEPTION 'Could not resolve owner UUID from FoodEntries; aborting.';
  END IF;

  CREATE TABLE IF NOT EXISTS "HealthWorkouts" (
    "Id"                  bigserial PRIMARY KEY,
    user_id               uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    workout_id            text NOT NULL,        -- HealthKit workout UUID
    start_at              timestamptz NOT NULL,
    end_at                timestamptz,
    activity_type_name    text,                 -- e.g. "Running", "Traditional Strength Training"
    duration_min          numeric,
    active_kcal           numeric,
    source_app            text,                 -- e.g. "Apple Watch", "Strava"
    local_date            date NOT NULL,        -- derived for day grouping
    cluster_id            uuid,                 -- duplicate cluster (null = no duplicates)
    ignored               boolean NOT NULL DEFAULT false,
    ignored_reason        text,                 -- null | 'duplicate' (auto) | 'user'
    ignored_at            timestamptz,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
  );
  EXECUTE format('ALTER TABLE "HealthWorkouts" ALTER COLUMN user_id SET DEFAULT %L', owner_uid);
END $$;

-- One row per (user, HealthKit workout). Re-sync upserts on this key and must
-- NOT clobber `ignored` (preserve the user's choice across syncs).
CREATE UNIQUE INDEX IF NOT EXISTS health_workouts_user_workout_uniq
  ON "HealthWorkouts" (user_id, workout_id);
CREATE INDEX IF NOT EXISTS health_workouts_user_day_idx
  ON "HealthWorkouts" (user_id, local_date DESC);

ALTER TABLE "HealthWorkouts" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "owner_only" ON "HealthWorkouts";
CREATE POLICY "owner_only" ON "HealthWorkouts"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

COMMIT;
