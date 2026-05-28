#!/usr/bin/env node
/**
 * Devnote #120 Phase C runner.
 *
 * Applies the RLS migration and runs four verification suites:
 *
 *   1. RLS-enabled check         — pg_class.relrowsecurity per table.
 *   2. Policy-shape check        — pg_policies row exists with
 *                                  USING + WITH CHECK referencing auth.uid().
 *   3. Role-switched read tests  — within a single transaction, SET LOCAL
 *                                  ROLE to anon vs authenticated + override
 *                                  request.jwt.claims so auth.uid() returns
 *                                  Joe's UID. anon sees 0, Joe sees all.
 *   4. WITH CHECK violation      — authenticated-as-Joe INSERT with a
 *                                  mismatched user_id must raise 42501.
 *
 * Why role-switching instead of HTTP JWTs:
 *   PostgREST's anon flow requires the project's anon API key, which lives
 *   only in the Supabase dashboard. The pg-level role + claim override is
 *   how PostgREST itself enforces RLS internally, so testing here covers
 *   the exact code path that protects Joe's rows once Phase D ships.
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

const uidPath = resolve(REPO_ROOT, 'data', 'joe-uid.txt')
const JOE_UID = readFileSync(uidPath, 'utf8').trim()
if (!/^[0-9a-f-]{36}$/i.test(JOE_UID)) {
  console.error(`Invalid UUID in ${uidPath}: ${JOE_UID}`)
  process.exit(1)
}
console.log(`Joe UUID: ${JOE_UID}`)

const sqlPath = join(__dirname, 'phase-c-enable-rls.sql')
const sql = readFileSync(sqlPath, 'utf8')
console.log(`SQL file: ${sqlPath} (${sql.length} chars)`)

/* -------- Connect via Supavisor pooler -------- */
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
    host, port: 6543, user, password: PW,
    database: 'postgres', ssl: { rejectUnauthorized: false },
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
if (!client) { console.error('Could not connect.'); process.exit(2) }

/* -------- Apply migration -------- */
console.log('\nApplying Phase C SQL…')
try {
  await client.query(sql)
  console.log('Migration SQL OK.')
} catch (err) {
  console.error('FAILED:', err.message)
  await client.end()
  process.exit(3)
}

async function q(text, params = []) {
  const r = await client.query(text, params)
  return r.rows
}

const TABLES = ['FoodEntries', 'ChatHistory', 'DevNotes', 'Meals', 'user_preferences']

/* -------- 1. RLS-enabled check -------- */
console.log('\n--- 1. RLS enabled per table ---')
for (const t of TABLES) {
  const [row] = await q(
    `SELECT relrowsecurity FROM pg_class WHERE relname = $1 AND relnamespace = 'public'::regnamespace`,
    [t],
  )
  console.log(`  ${t.padEnd(17)} relrowsecurity=${row?.relrowsecurity}`)
  if (!row?.relrowsecurity) {
    console.error(`FAIL: RLS not enabled on ${t}`)
    await client.end()
    process.exit(4)
  }
}

/* -------- 2. Policy shape check -------- */
console.log('\n--- 2. owner_only policy shape ---')
for (const t of TABLES) {
  const [row] = await q(
    `SELECT policyname, cmd, qual, with_check
       FROM pg_policies
      WHERE schemaname = 'public' AND tablename = $1 AND policyname = 'owner_only'`,
    [t],
  )
  if (!row) {
    console.error(`FAIL: no owner_only policy on ${t}`)
    await client.end()
    process.exit(5)
  }
  const usingOk = /auth\.uid\(\)\s*=\s*user_id/.test(row.qual ?? '')
  const checkOk = /auth\.uid\(\)\s*=\s*user_id/.test(row.with_check ?? '')
  console.log(`  ${t.padEnd(17)} cmd=${row.cmd}  using=${usingOk ? 'ok' : 'BAD'}  check=${checkOk ? 'ok' : 'BAD'}`)
  if (!usingOk || !checkOk) {
    console.error(`FAIL: ${t} policy missing expected expression`)
    await client.end()
    process.exit(6)
  }
}

/* -------- 3. Role-switched reads -------- */
console.log('\n--- 3. Read counts per role ---')

// Baseline (service_role / superuser-equivalent via pooler): should see all rows.
const baselineCounts = {}
for (const t of TABLES) {
  const [{ n }] = await q(`SELECT count(*)::int AS n FROM "${t}"`)
  baselineCounts[t] = n
}
console.log(`  service-role baseline: ${JSON.stringify(baselineCounts)}`)

// Anon: should see 0 everywhere.
await client.query('BEGIN')
try {
  await client.query(`SET LOCAL role anon`)
  await client.query(`SELECT set_config('request.jwt.claims', '{}', true)`)
  for (const t of TABLES) {
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM "${t}"`)
    console.log(`  anon            ${t.padEnd(17)} sees ${n}`)
    if (n !== 0) {
      console.error(`FAIL: anon sees ${n} rows on ${t}; expected 0`)
      await client.query('ROLLBACK')
      await client.end()
      process.exit(7)
    }
  }
} finally {
  await client.query('ROLLBACK').catch(() => {/* ignore */})
}

// Joe (authenticated): should see all his rows.
await client.query('BEGIN')
try {
  await client.query(`SET LOCAL role authenticated`)
  const claims = JSON.stringify({ sub: JOE_UID, role: 'authenticated' })
  await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [claims])
  for (const t of TABLES) {
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM "${t}"`)
    console.log(`  joe-jwt         ${t.padEnd(17)} sees ${n}`)
    if (n !== baselineCounts[t]) {
      console.error(`FAIL: joe-jwt sees ${n} on ${t}; expected ${baselineCounts[t]}`)
      await client.query('ROLLBACK')
      await client.end()
      process.exit(8)
    }
  }
} finally {
  await client.query('ROLLBACK').catch(() => {/* ignore */})
}

/* -------- 4. WITH CHECK violation -------- */
console.log('\n--- 4. WITH CHECK enforcement ---')
const fakeUid = '11111111-1111-1111-1111-111111111111'
await client.query('BEGIN')
let policyViolation = false
try {
  await client.query(`SET LOCAL role authenticated`)
  const claims = JSON.stringify({ sub: JOE_UID, role: 'authenticated' })
  await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [claims])
  // INSERT into Meals with a user_id that is NOT Joe's. WITH CHECK should
  // reject because auth.uid() (Joe) != user_id (fake).
  await client.query(
    `INSERT INTO "Meals" ("Title", "Calories", "Protein", "Carbs", "Fat", user_id)
     VALUES ('rls-with-check-test', 0, 0, 0, 0, $1)`,
    [fakeUid],
  )
  console.error('FAIL: WITH CHECK did not reject mismatched user_id INSERT')
  await client.query('ROLLBACK')
  await client.end()
  process.exit(9)
} catch (err) {
  if (err.code === '42501') {
    policyViolation = true
    console.log(`  Joe INSERT with foreign user_id rejected with 42501 (RLS violation) ✓`)
  } else {
    console.error(`FAIL: unexpected error: ${err.code} ${err.message}`)
    await client.query('ROLLBACK').catch(() => {/* ignore */})
    await client.end()
    process.exit(10)
  }
} finally {
  await client.query('ROLLBACK').catch(() => {/* ignore */})
}
if (!policyViolation) {
  await client.end()
  process.exit(11)
}

/* -------- 5. Authenticated-as-Joe legitimate INSERT (then rollback) -------- */
console.log('\n--- 5. Joe INSERT with own user_id (sanity, rolled back) ---')
await client.query('BEGIN')
try {
  await client.query(`SET LOCAL role authenticated`)
  const claims = JSON.stringify({ sub: JOE_UID, role: 'authenticated' })
  await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [claims])
  const r = await client.query(
    `INSERT INTO "Meals" ("Title", "Calories", "Protein", "Carbs", "Fat", user_id)
     VALUES ('rls-self-insert-test', 0, 0, 0, 0, $1)
     RETURNING "Id"`,
    [JOE_UID],
  )
  console.log(`  Insert succeeded; new Id=${r.rows[0].Id} (rolled back)`)
} catch (err) {
  console.error(`FAIL: Joe legitimate INSERT rejected: ${err.code} ${err.message}`)
  await client.query('ROLLBACK').catch(() => {/* ignore */})
  await client.end()
  process.exit(12)
} finally {
  await client.query('ROLLBACK').catch(() => {/* ignore */})
}

await client.end()
console.log('\nPhase C complete. RLS live, owner_only policies enforced.')
console.log('Live app continues working because service_role bypasses RLS.')
