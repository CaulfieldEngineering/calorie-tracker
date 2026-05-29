#!/usr/bin/env node
/**
 * Phase D runner — apply the COALESCE-DEFAULT migration and run the
 * full verification matrix Joe asked for.
 *
 * Matrix:
 *   1. service-role baseline — every table returns all rows (sanity).
 *   2. SQL role-switch as authenticated + Joe's JWT claim — same row
 *      counts as baseline (RLS filtering for Joe).
 *   3. SQL role-switch as authenticated + fake UUID claim — 0 rows.
 *   4. INSERT as service-role omitting user_id — stamps Joe via the
 *      COALESCE default. Rolled back.
 *   5. INSERT as authenticated + Joe claim, omitting user_id — stamps
 *      auth.uid() = Joe. Rolled back.
 *   6. INSERT as authenticated + Joe claim, explicit user_id = fake —
 *      REJECTED by WITH CHECK (42501).
 *
 * Same SQL role-switching pattern Phase C used. Doesn't need
 * SUPABASE_ANON_KEY or SUPABASE_JWT_SECRET — both of those are needed
 * for true HTTP-level testing (Phase E pre-work), but the pg-level
 * tests exercise the exact code path PostgREST runs internally.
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

const JOE_UID = readFileSync(resolve(REPO_ROOT, 'data', 'joe-uid.txt'), 'utf8').trim()
if (!/^[0-9a-f-]{36}$/i.test(JOE_UID)) {
  console.error(`Invalid UUID in data/joe-uid.txt: ${JOE_UID}`)
  process.exit(1)
}
console.log(`Joe UUID: ${JOE_UID}`)

const sqlPath = join(__dirname, 'phase-d-coalesce-defaults.sql')
const sql = readFileSync(sqlPath, 'utf8').replaceAll('__JOE_UID__', JOE_UID)

/* -------- Connect via Supavisor pooler -------- */
const ref = new URL(SUPA_URL).host.split('.')[0]
const REGIONS = [
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
  'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-central-1', 'eu-central-2', 'eu-north-1',
  'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2',
  'ap-south-1', 'ca-central-1', 'sa-east-1',
]
const ATTEMPTS = []
for (const prefix of ['aws-1', 'aws-0']) for (const r of REGIONS) {
  ATTEMPTS.push({ host: `${prefix}-${r}.pooler.supabase.com`, user: `postgres.${ref}` })
}

let client = null
for (const { host, user } of ATTEMPTS) {
  process.stdout.write(`Trying ${user}@${host} … `)
  const c = new pg.Client({
    host, port: 6543, user, password: PW,
    database: 'postgres', ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 5000,
  })
  try { await c.connect(); console.log('OK'); client = c; break }
  catch (err) { console.log(err.code ?? err.message ?? 'unknown'); try { await c.end() } catch {} }
}
if (!client) { console.error('Could not connect.'); process.exit(2) }

/* -------- Apply migration -------- */
console.log('\nApplying Phase D SQL…')
try { await client.query(sql); console.log('Migration OK.') }
catch (err) { console.error('FAILED:', err.message); await client.end(); process.exit(3) }

async function q(text, params = []) {
  return (await client.query(text, params)).rows
}

const TABLES = ['FoodEntries', 'ChatHistory', 'DevNotes', 'Meals']

/* -------- 1. service-role baseline -------- */
console.log('\n--- 1. Service-role baseline (RLS bypass) ---')
const baseline = {}
for (const t of TABLES) {
  const [{ n }] = await q(`SELECT count(*)::int AS n FROM "${t}"`)
  baseline[t] = n
  console.log(`  ${t.padEnd(13)} ${n} rows`)
}

/* -------- 2. authenticated as Joe (via SQL role-switch) -------- */
console.log('\n--- 2. authenticated + Joe JWT claim ---')
await client.query('BEGIN')
try {
  await client.query(`SET LOCAL role authenticated`)
  await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: JOE_UID, role: 'authenticated' }),
  ])
  for (const t of TABLES) {
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM "${t}"`)
    const ok = n === baseline[t]
    console.log(`  ${t.padEnd(13)} ${n} rows${ok ? ' ✓' : ' ✗ expected ' + baseline[t]}`)
    if (!ok) { await client.query('ROLLBACK'); await client.end(); process.exit(4) }
  }
} finally { await client.query('ROLLBACK').catch(() => {}) }

/* -------- 3. authenticated as fake UUID -------- */
console.log('\n--- 3. authenticated + fake-user JWT claim ---')
const fakeUid = '11111111-1111-1111-1111-111111111111'
await client.query('BEGIN')
try {
  await client.query(`SET LOCAL role authenticated`)
  await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: fakeUid, role: 'authenticated' }),
  ])
  for (const t of TABLES) {
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM "${t}"`)
    const ok = n === 0
    console.log(`  ${t.padEnd(13)} ${n} rows${ok ? ' ✓' : ' ✗ expected 0'}`)
    if (!ok) { await client.query('ROLLBACK'); await client.end(); process.exit(5) }
  }
} finally { await client.query('ROLLBACK').catch(() => {}) }

/* -------- 4. service-role INSERT omitting user_id → Joe -------- */
console.log('\n--- 4. INSERT as service-role, no user_id (expect Joe default) ---')
await client.query('BEGIN')
try {
  const r = await client.query(
    `INSERT INTO "Meals" ("Title", "Calories", "Protein", "Carbs", "Fat")
     VALUES ('phase-d-srv-insert', 0, 0, 0, 0)
     RETURNING user_id`,
  )
  const stamped = r.rows[0].user_id
  const ok = stamped === JOE_UID
  console.log(`  user_id stamped: ${stamped}${ok ? ' ✓' : ' ✗ expected ' + JOE_UID}`)
  if (!ok) { await client.query('ROLLBACK'); await client.end(); process.exit(6) }
} finally { await client.query('ROLLBACK').catch(() => {}) }

/* -------- 5. authenticated INSERT omitting user_id → auth.uid() -------- */
console.log('\n--- 5. INSERT as authenticated+Joe, no user_id (expect auth.uid() = Joe) ---')
await client.query('BEGIN')
try {
  await client.query(`SET LOCAL role authenticated`)
  await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: JOE_UID, role: 'authenticated' }),
  ])
  const r = await client.query(
    `INSERT INTO "Meals" ("Title", "Calories", "Protein", "Carbs", "Fat")
     VALUES ('phase-d-auth-insert', 0, 0, 0, 0)
     RETURNING user_id`,
  )
  const stamped = r.rows[0].user_id
  const ok = stamped === JOE_UID
  console.log(`  user_id stamped: ${stamped}${ok ? ' ✓' : ' ✗ expected ' + JOE_UID}`)
  if (!ok) { await client.query('ROLLBACK'); await client.end(); process.exit(7) }
} finally { await client.query('ROLLBACK').catch(() => {}) }

/* -------- 6. authenticated INSERT with mismatched user_id → reject -------- */
console.log('\n--- 6. INSERT as authenticated+Joe, explicit user_id=fake (expect 42501) ---')
await client.query('BEGIN')
let rejected = false
try {
  await client.query(`SET LOCAL role authenticated`)
  await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: JOE_UID, role: 'authenticated' }),
  ])
  await client.query(
    `INSERT INTO "Meals" ("Title", "Calories", "Protein", "Carbs", "Fat", user_id)
     VALUES ('phase-d-cross-insert', 0, 0, 0, 0, $1)`,
    [fakeUid],
  )
  console.error('  ✗ INSERT was NOT rejected')
} catch (err) {
  if (err.code === '42501') { rejected = true; console.log(`  rejected with 42501 ✓`) }
  else { console.error(`  ✗ unexpected ${err.code} ${err.message}`) }
} finally { await client.query('ROLLBACK').catch(() => {}) }
if (!rejected) { await client.end(); process.exit(8) }

/* -------- 7. Default expression check -------- */
console.log('\n--- 7. Confirm DEFAULT expression is COALESCE(auth.uid(), <Joe>) ---')
const defaults = await q(`
  SELECT table_name, column_default
  FROM information_schema.columns
  WHERE table_schema='public' AND column_name='user_id'
    AND table_name IN ('FoodEntries','ChatHistory','DevNotes','Meals')
  ORDER BY table_name
`)
for (const d of defaults) {
  const ok = /coalesce\(auth\.uid\(\)/i.test(d.column_default ?? '') && (d.column_default ?? '').includes(JOE_UID)
  console.log(`  ${d.table_name.padEnd(13)} ${d.column_default}${ok ? ' ✓' : ' ✗'}`)
  if (!ok) { await client.end(); process.exit(9) }
}

await client.end()
console.log('\nPhase D SQL + matrix verification PASSED.')
console.log('Live app behavior unchanged (no JWT being sent yet → service-role mode still selected).')
