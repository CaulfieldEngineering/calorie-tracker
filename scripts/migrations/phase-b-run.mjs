#!/usr/bin/env node
/**
 * Devnote #120 Phase B runner.
 *
 * 1. Reads data/joe-uid.txt and validates UUID shape.
 * 2. Reads phase-b-add-user-id.sql, substitutes __JOE_UID__.
 * 3. Connects to Joe's Supabase Postgres via the Supavisor pooler
 *    (auto-probes regions, like scripts/migrations/run-supabase-sql.mjs
 *    does for the #112 migration).
 * 4. Executes the SQL inside a transaction.
 * 5. Runs verification queries: row counts, NULL-user_id counts, FK
 *    enforcement, user_preferences shape.
 *
 * Failures at any step roll back the transaction (BEGIN…COMMIT in the
 * SQL file) and exit non-zero so a re-run is safe.
 */

import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..')

const envPath = resolve(REPO_ROOT, '.env.local')
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

const SUPA_URL = process.env.SUPABASE_URL
const PW = process.env.SUPABASE_PROJECT_PASSWORD
if (!SUPA_URL || !PW) {
  console.error('Missing SUPABASE_URL or SUPABASE_PROJECT_PASSWORD')
  process.exit(1)
}

/* -------- 1. Load + validate Joe's UUID -------- */
const uidPath = resolve(REPO_ROOT, 'data', 'joe-uid.txt')
if (!existsSync(uidPath)) {
  console.error(`Missing ${uidPath} — run phase-a-create-joe-user.mjs first.`)
  process.exit(1)
}
const JOE_UID = readFileSync(uidPath, 'utf8').trim()
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(JOE_UID)) {
  console.error(`Invalid UUID in ${uidPath}: ${JOE_UID}`)
  process.exit(1)
}
console.log(`Joe UUID: ${JOE_UID}`)

/* -------- 2. Load + substitute SQL -------- */
const sqlPath = join(__dirname, 'phase-b-add-user-id.sql')
let sql = readFileSync(sqlPath, 'utf8')
sql = sql.replaceAll('__JOE_UID__', JOE_UID)
const charCount = sql.length
console.log(`SQL file: ${sqlPath} (${charCount} chars after substitution)`)

/* -------- 3. Connect via Supavisor pooler -------- */
const ref = new URL(SUPA_URL).host.split('.')[0]
const REGIONS = [
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
  'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-central-1', 'eu-central-2', 'eu-north-1',
  'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2',
  'ap-south-1', 'ca-central-1', 'sa-east-1',
]
const ATTEMPTS = []
for (const prefix of ['aws-1', 'aws-0']) {
  for (const r of REGIONS) {
    ATTEMPTS.push({ host: `${prefix}-${r}.pooler.supabase.com`, user: `postgres.${ref}` })
  }
}

let client = null
for (const { host, user } of ATTEMPTS) {
  process.stdout.write(`Trying ${user}@${host} … `)
  const c = new pg.Client({
    host,
    port: 6543,
    user,
    password: PW,
    database: 'postgres',
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 5000,
  })
  try {
    await c.connect()
    console.log('OK')
    client = c
    break
  } catch (err) {
    console.log(err.code ?? err.message ?? 'unknown')
    try { await c.end() } catch {/* ignore */}
  }
}
if (!client) {
  console.error('Could not connect to any pooler region.')
  process.exit(2)
}

/* -------- 4. Execute the migration -------- */
console.log('Executing migration SQL…')
try {
  await client.query(sql)
  console.log('Migration SQL OK.')
} catch (err) {
  console.error('Migration FAILED:', err.message)
  console.error('The BEGIN…COMMIT block rolled back; no partial state.')
  await client.end()
  process.exit(3)
}

/* -------- 5. Verification queries -------- */
console.log()
console.log('--- Verification ---')

async function q(sqlText, params = []) {
  const r = await client.query(sqlText, params)
  return r.rows
}

const tables = ['FoodEntries', 'ChatHistory', 'DevNotes', 'Meals']
let anyMiss = false
for (const t of tables) {
  const [{ total }] = await q(`SELECT COUNT(*)::int AS total FROM "${t}"`)
  const [{ nulls }] = await q(`SELECT COUNT(*)::int AS nulls FROM "${t}" WHERE user_id IS NULL`)
  const [{ joes }] = await q(
    `SELECT COUNT(*)::int AS joes FROM "${t}" WHERE user_id = $1`,
    [JOE_UID],
  )
  console.log(`  ${t.padEnd(13)} rows=${total}  nulls=${nulls}  joe=${joes}`)
  if (nulls > 0) anyMiss = true
}

if (anyMiss) {
  console.error('FAIL: at least one table has NULL user_id rows after backfill.')
  await client.end()
  process.exit(4)
}
console.log('  All rows have user_id stamped. ✓')

// user_preferences
const prefs = await q(
  `SELECT user_id, daily_calories, daily_protein, created_at FROM user_preferences WHERE user_id = $1`,
  [JOE_UID],
)
if (prefs.length !== 1) {
  console.error(`FAIL: user_preferences row for Joe — expected 1, got ${prefs.length}`)
  await client.end()
  process.exit(5)
}
console.log(`  user_preferences: daily_calories=${prefs[0].daily_calories} daily_protein=${prefs[0].daily_protein}`)
if (prefs[0].daily_calories !== 1700 || prefs[0].daily_protein !== 160) {
  console.error('FAIL: user_preferences values don\'t match the seeded 1700/160.')
  await client.end()
  process.exit(6)
}
console.log('  user_preferences seeded correctly. ✓')

// FK enforcement check — try inserting a row referencing a non-existent UUID.
console.log()
console.log('FK enforcement smoke test (will deliberately fail and rollback)…')
const fakeUid = '00000000-0000-0000-0000-000000000000'
try {
  await client.query('BEGIN')
  await client.query(
    `INSERT INTO "Meals" ("Title", "Calories", "Protein", "Carbs", "Fat", user_id)
     VALUES ('fk-smoke-test', 0, 0, 0, 0, $1)`,
    [fakeUid],
  )
  await client.query('ROLLBACK')
  console.error('FAIL: FK constraint did NOT enforce — fake UUID was accepted.')
  await client.end()
  process.exit(7)
} catch (err) {
  await client.query('ROLLBACK').catch(() => {/* ignore */})
  if (err.code === '23503') {
    console.log(`  FK rejected fake UUID with 23503 foreign_key_violation. ✓`)
  } else {
    console.error(`FAIL: unexpected error from FK smoke test: ${err.code} ${err.message}`)
    await client.end()
    process.exit(8)
  }
}

// Index presence
const indexes = await q(
  `SELECT indexname FROM pg_indexes
   WHERE schemaname = 'public'
     AND indexname IN (
       'idx_food_entries_user_id',
       'idx_chat_history_user_id',
       'idx_dev_notes_user_id',
       'idx_meals_user_id',
       'idx_user_preferences_user_id'
     )
   ORDER BY indexname`,
)
console.log()
console.log('Indexes present:')
for (const i of indexes) console.log(`  ${i.indexname} ✓`)
if (indexes.length !== 5) {
  console.error(`FAIL: expected 5 user_id indexes, found ${indexes.length}`)
  await client.end()
  process.exit(9)
}

// Verify DEFAULT is set on each migrated column (transitional safety net).
const defaults = await q(`
  SELECT table_name, column_default
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND column_name = 'user_id'
    AND table_name IN ('FoodEntries','ChatHistory','DevNotes','Meals')
  ORDER BY table_name
`)
console.log()
console.log('Transitional DEFAULT (must be dropped before any 2nd user signs up):')
for (const d of defaults) {
  const hasJoe = String(d.column_default ?? '').includes(JOE_UID)
  console.log(`  ${d.table_name.padEnd(13)} default=${d.column_default}  joe?=${hasJoe ? '✓' : 'NO'}`)
  if (!hasJoe) {
    console.error('FAIL: column DEFAULT not set or not Joe UUID')
    await client.end()
    process.exit(10)
  }
}

await client.end()
console.log()
console.log('Phase B complete. Live app behavior unchanged (no RLS yet).')
