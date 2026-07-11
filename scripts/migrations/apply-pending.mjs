#!/usr/bin/env node
/**
 * Durable migration runner — applies any *.sql migration that prod hasn't
 * seen yet, tracked in a `public.schema_migrations` table so re-runs are
 * no-ops. This is the thing that was MISSING: the two 2026 health migrations
 * sat un-applied in prod for weeks because nothing ran them (Joe never used
 * the Supabase dashboard, and there was no automation). See
 * .github/workflows/db-migrate.yml — this runs automatically on merge to main.
 *
 * Credentials: reads SUPABASE_URL + SUPABASE_PROJECT_PASSWORD from the
 * environment (GitHub Actions secrets in CI), falling back to repo-root
 * .env.local for local runs. Connects via the Supavisor pooler, same as
 * run-supabase-sql.mjs.
 *
 * Contract for a migration file to be auto-applied:
 *   - Named  YYYY-MM-DD-<slug>.sql  (date prefix → chronological order).
 *   - IDEMPOTENT: guarded with IF NOT EXISTS / DROP..IF EXISTS / DO $$ blocks,
 *     so a partial-then-retry or a manual pre-apply never double-faults.
 *   - Self-contained DDL/DML — no placeholder tokens needing substitution.
 *
 * Migrations that must NOT auto-apply (posture changes gated on a separate,
 * deliberate rollout) are listed in MANUAL below and are skipped with a note.
 *
 * Usage:
 *   node scripts/migrations/apply-pending.mjs           # apply pending
 *   node scripts/migrations/apply-pending.mjs --dry-run # list, apply nothing
 */
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import pg from 'pg'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DRY = process.argv.includes('--dry-run')

// Migrations that are intentionally NOT auto-applied. Each stays a manual,
// deliberate step. Key = filename; value = why.
const MANUAL = {
  '2026-06-25-storage-attachments-rls.sql':
    'flips on GLOBAL storage.objects RLS; apply deliberately when JWT auth is enabled (photos 403 otherwise). See the file header.',
}

// ── Load .env.local for local runs (CI supplies real env vars) ────────────────
try {
  for (const raw of readFileSync(join(__dirname, '..', '..', '.env.local'), 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const k = line.slice(0, eq).trim()
    let v = line.slice(eq + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    if (!(k in process.env)) process.env[k] = v
  }
} catch {
  // no .env.local (CI) — rely on process.env
}

const SUPA_URL = process.env.SUPABASE_URL
const PW = process.env.SUPABASE_PROJECT_PASSWORD
if (!SUPA_URL || !PW) {
  console.error('Missing SUPABASE_URL or SUPABASE_PROJECT_PASSWORD in the environment.')
  process.exit(1)
}
const ref = new URL(SUPA_URL).host.split('.')[0]

// ── Connect via the Supavisor pooler (region unknown → probe) ─────────────────
const REGIONS = [
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
  'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-central-1', 'eu-central-2', 'eu-north-1',
  'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2',
  'ap-south-1', 'ca-central-1', 'sa-east-1',
]
const ATTEMPTS = []
for (const prefix of ['aws-1', 'aws-0']) {
  for (const r of REGIONS) ATTEMPTS.push({ host: `${prefix}-${r}.pooler.supabase.com`, user: `postgres.${ref}` })
}

let client = null
for (const { host, user } of ATTEMPTS) {
  const c = new pg.Client({
    host, port: 6543, user, password: PW, database: 'postgres',
    ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 5000,
  })
  try { await c.connect(); console.log(`connected: ${user}@${host}`); client = c; break }
  catch { try { await c.end() } catch { /* ignore */ } }
}
if (!client) {
  console.error('Could not connect to any pooler region.')
  process.exit(3)
}

try {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename    text PRIMARY KEY,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )
  `)

  const { rows } = await client.query('SELECT filename FROM public.schema_migrations')
  const applied = new Set(rows.map((r) => r.filename))

  // Only date-prefixed migrations (YYYY-MM-DD-<slug>.sql). Excludes the
  // historical phase-b/c/d-*.sql RLS-rollout helpers, which carry placeholder
  // tokens (__JOE_UID__), were applied once via their own .mjs runners, and
  // are not paste-runnable.
  const MIGRATION_RE = /^\d{4}-\d{2}-\d{2}-.*\.sql$/
  const files = readdirSync(__dirname).filter((f) => MIGRATION_RE.test(f)).sort()
  let ran = 0
  let skipped = 0

  for (const f of files) {
    if (applied.has(f)) { continue }
    if (MANUAL[f]) {
      console.log(`SKIP (manual): ${f} — ${MANUAL[f]}`)
      skipped++
      continue
    }
    if (DRY) {
      console.log(`WOULD APPLY: ${f}`)
      ran++
      continue
    }
    const sql = readFileSync(join(__dirname, f), 'utf8')
    process.stdout.write(`APPLY: ${f} (${sql.length} chars) … `)
    try {
      await client.query('BEGIN')
      await client.query(sql)
      await client.query('INSERT INTO public.schema_migrations (filename) VALUES ($1)', [f])
      await client.query('COMMIT')
      console.log('OK')
      ran++
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      console.error(`FAILED: ${err.message}`)
      await client.end()
      process.exit(2)
    }
  }

  console.log(`\n${DRY ? 'DRY-RUN' : 'DONE'} — ${ran} ${DRY ? 'pending' : 'applied'}, ${skipped} manual-skipped, ${applied.size} already recorded.`)
} finally {
  await client.end()
}
