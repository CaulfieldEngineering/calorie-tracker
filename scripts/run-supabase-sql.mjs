#!/usr/bin/env node
/**
 * One-off: run a SQL file against Joe's Supabase Postgres via direct
 * connection (pooler). Used by the #112 migration to apply schema
 * fixes that PostgREST can't (DDL).
 *
 * Usage: node scripts/run-supabase-sql.mjs <path-to.sql>
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import pg from 'pg'

const __dirname = dirname(fileURLToPath(import.meta.url))
for (const raw of readFileSync(join(__dirname, '..', '.env.local'), 'utf8').split('\n')) {
  const line = raw.trim()
  if (!line || line.startsWith('#')) continue
  const eq = line.indexOf('=')
  if (eq < 0) continue
  const k = line.slice(0, eq).trim()
  let v = line.slice(eq + 1).trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
  if (!(k in process.env)) process.env[k] = v
}

const SUPA_URL = process.env.SUPABASE_URL
const PW = process.env.SUPABASE_PROJECT_PASSWORD
const sqlFile = process.argv[2]
if (!sqlFile) {
  console.error('Usage: node scripts/run-supabase-sql.mjs <path-to.sql>')
  process.exit(1)
}

// Derive project ref from URL: https://<ref>.supabase.co
const ref = new URL(SUPA_URL).host.split('.')[0]

// Try Supavisor pooler regions in sequence. The pooler host is
// aws-0-<region>.pooler.supabase.com:6543 and the username is
// `postgres.<project-ref>`.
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
    try { await c.end() } catch { /* ignore */ }
  }
}
if (!client) {
  console.error('Could not connect — Joe needs to share the region or paste the SQL manually.')
  process.exit(3)
}

const sql = readFileSync(sqlFile, 'utf8')
console.log(`Running ${sqlFile} (${sql.length} chars) …`)
try {
  await client.query(sql)
  console.log('OK')
} catch (err) {
  console.error('FAILED:', err.message)
  process.exit(2)
} finally {
  await client.end()
}
