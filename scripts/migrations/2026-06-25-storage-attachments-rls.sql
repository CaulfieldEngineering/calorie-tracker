-- ===========================================================================
-- Storage RLS policy for the private "attachments" bucket.
--
-- WHY THIS EXISTS (and why it is NOT the active photo-regression fix):
--   Phase C (#120) enabled RLS + owner_only on the five DATA tables but
--   never created any policy on storage.objects. Today that is HARMLESS:
--   production runs the api/_lib/supabase.ts adapter under service_role
--   (SUPABASE_ANON_KEY / VITE_SUPABASE_* are NOT set in Vercel, so no client
--   JWT is ever sent), and service_role BYPASSES RLS — uploads and signed-URL
--   minting work fine. The current "old photos don't display" regression was
--   a client-side stale-URL / rendering issue, fixed separately.
--
--   This file is the LATENT fix: the moment JWT auth is turned on
--   (SUPABASE_ANON_KEY set in Vercel + a real login), every storage request
--   runs as the "authenticated" role against an EMPTY storage policy set and
--   is DENIED — new uploads 403 and signed-URL minting 403, so photos break
--   on BOTH upload and display. Apply this migration BEFORE enabling auth.
--
-- DESIGN: single-user app, so grant the authenticated role full access to
--   the attachments bucket (one user => "any authenticated user" == "the
--   user"). This also sidesteps the owner=NULL problem: the 50+ existing
--   objects were uploaded under service_role and have a NULL owner, so an
--   owner = auth.uid() policy would lock the user out of their own old
--   photos. If this ever becomes multi-tenant, replace the bucket-scoped
--   policy with an owner-scoped one AND backfill storage.objects.owner.
--
-- Idempotent: DROP POLICY IF EXISTS then CREATE. service_role is unaffected.
-- ===========================================================================

BEGIN;

-- RLS is already enabled on storage.objects by Supabase default; the ENABLE
-- is a harmless no-op kept for explicitness.
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "attachments_authenticated_all" ON storage.objects;
CREATE POLICY "attachments_authenticated_all" ON storage.objects
  FOR ALL
  TO authenticated
  USING      (bucket_id = 'attachments')
  WITH CHECK (bucket_id = 'attachments');

COMMIT;

-- Apply with: node --env-file=.env.local scripts/migrations/run-supabase-sql.mjs \
--   scripts/migrations/2026-06-25-storage-attachments-rls.sql
-- Verify after enabling auth: a logged-in user can upload a new photo and old
-- photos still display (Vercel logs should NOT show "[supabase] batch sign
-- failed: 403").
