# Schema migrations

**To ship a schema change:** drop a `YYYY-MM-DD-<slug>.sql` file in this
directory, write it **idempotently** (`IF NOT EXISTS`, `DROP … IF EXISTS`,
`DO $$` guards), and merge to `main`. The `db-migrate` GitHub Action runs
`apply-pending.mjs` against prod automatically — no dashboard, no manual step.

- `apply-pending.mjs` — the runner. Tracks applied files in
  `public.schema_migrations` and runs only the ones prod hasn't seen. Safe to
  re-run (no-op). Locally: `node scripts/migrations/apply-pending.mjs`
  (reads `.env.local`); add `--dry-run` to preview. In CI it reads the
  `SUPABASE_URL` + `SUPABASE_PROJECT_PASSWORD` repo secrets.
- Only `YYYY-MM-DD-*.sql` files are auto-applied. The `phase-b/c/d-*.sql`
  helpers carry placeholder tokens and were applied once via their `.mjs`
  runners — the date filter excludes them.
- `2026-06-25-storage-attachments-rls.sql` is **manual-skipped** on purpose
  (it flips on global storage RLS; apply deliberately when JWT auth is turned
  on, or photos 403). See the `MANUAL` map in `apply-pending.mjs`.

> History: the 2026-06-24 + 2026-07-05 health migrations sat un-applied in
> prod for weeks because nothing ran them. This runner + workflow is the fix.

---

# Archived one-shot scripts

Historical data-migration + diagnostic scripts. They ran at a
specific point in the app's evolution and are kept here for
reference / audit trail rather than ongoing use.

| Script | Era | Purpose |
|---|---|---|
| `nocodb-probe.mjs` | #107 | Diagnostic probe of NocoDB to discover the 5 req/s cap. |
| `setup-nocodb.mjs` | early | Initial NocoDB project setup. |
| `ensure-devnote-source-auto.mjs` | #81 | One-shot fix for a NocoDB DevNotes Source enum. |
| `find-phantom-entries.mjs` | #84 | Diagnostic for the phantom-log saga. |
| `delete-phantoms.mjs` | #84 | Cleanup for the same. |
| `backfill-food-entry-titles.mjs` | early | One-shot Title backfill. |
| `reformat-food-entries.mjs` | early | One-shot Description reformat. |
| `export-nocodb.mjs` | #111 | Snapshot NocoDB data to `data/*.json`. |
| `run-supabase-sql.mjs` | #112 | Direct Postgres connection for DDL. |
| `probe-supabase.mjs` | #112 | Health check the Supabase project + bucket. |
| `import-supabase.mjs` | #112 | Bulk import `data/*.json` to Supabase via PostgREST. |
| `migrate-attachments.mjs` | #112 | Re-upload NocoDB attachments to Supabase Storage. |
| `smoke-supabase-adapter.mjs` | #112 | End-to-end CRUD + storage roundtrip against live Supabase. |

None of these should need to run again. Don't delete — they
document HOW the migrations happened.
