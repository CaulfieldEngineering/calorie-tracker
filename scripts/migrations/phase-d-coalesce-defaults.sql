-- ===========================================================================
-- Devnote #120 Phase D — column DEFAULT swap to COALESCE(auth.uid(), Joe).
--
-- Phase B set user_id DEFAULT '<Joe UUID>'::uuid so service-role INSERTs from
-- the existing adapter (which doesn't supply user_id) auto-stamped Joe. That
-- worked while Joe was the only user, but it's wrong once the adapter starts
-- forwarding user JWTs: a JWT-bearing INSERT that omits user_id should stamp
-- the AUTHENTICATED USER, not Joe.
--
-- The COALESCE expression does the right thing in both modes:
--   - service-role context  : auth.uid() returns NULL  → falls back to Joe
--   - authenticated context : auth.uid() returns sub   → stamps that user
--
-- RLS still enforces WITH CHECK on top — if a malicious JWT tried to INSERT
-- with an explicit user_id that didn't match its sub, the policy rejects.
--
-- Idempotent: re-runs are no-ops (ALTER COLUMN SET DEFAULT is overwrite-safe;
-- the new expression is just a longer string).
--
-- The runner substitutes __JOE_UID__ at execute time so the literal UUID
-- isn't checked in.
-- ===========================================================================

BEGIN;

ALTER TABLE "FoodEntries"
  ALTER COLUMN user_id
  SET DEFAULT COALESCE(auth.uid(), '__JOE_UID__'::uuid);

ALTER TABLE "ChatHistory"
  ALTER COLUMN user_id
  SET DEFAULT COALESCE(auth.uid(), '__JOE_UID__'::uuid);

ALTER TABLE "DevNotes"
  ALTER COLUMN user_id
  SET DEFAULT COALESCE(auth.uid(), '__JOE_UID__'::uuid);

ALTER TABLE "Meals"
  ALTER COLUMN user_id
  SET DEFAULT COALESCE(auth.uid(), '__JOE_UID__'::uuid);

COMMIT;
