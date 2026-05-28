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
