#!/usr/bin/env node
/**
 * Snapshot every per-user table out of Supabase to data/*.json
 * (devnote #120 Phase A — backup before the user_id migration).
 *
 * Mirrors the public surface of export-nocodb.mjs but reads from
 * Supabase PostgREST via the service_role key (bypasses RLS).
 *
 * Usage:
 *   node scripts/migrations/export-supabase.mjs
 *
 * Outputs to ./data/, gitignored. Fails loud on any non-2xx.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..')

// Load .env.local without dotenv dep — matches the pattern used by the
// other one-shot scripts in this repo.
const envPath = resolve(REPO_ROOT, '.env.local')
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

const SUPABASE_URL = process.env.SUPABASE_URL
const SERVICE_ROLE = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local')
  process.exit(1)
}

const TABLES = ['FoodEntries', 'ChatHistory', 'DevNotes', 'Meals']
const OUT_FILES = {
  FoodEntries: 'food-entries.json',
  ChatHistory: 'chat-history.json',
  DevNotes: 'dev-notes.json',
  Meals: 'meals.json',
}

const DATA_DIR = resolve(REPO_ROOT, 'data')
if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true })

/**
 * PostgREST caps at ~1000 rows per request unless paginated. Use
 * Range: bytes=N-M to get the full table. Service-role bypasses RLS.
 */
async function fetchAll(table) {
  const all = []
  const PAGE = 1000
  let offset = 0
  while (true) {
    const url = `${SUPABASE_URL}/rest/v1/${table}?select=*&order=Id.asc&limit=${PAGE}&offset=${offset}`
    const res = await fetch(url, {
      headers: {
        apikey: SERVICE_ROLE,
        Authorization: `Bearer ${SERVICE_ROLE}`,
        // Range-Unit so PostgREST returns Content-Range with total
        // count — lets us short-circuit when we've grabbed everything.
        'Range-Unit': 'items',
        Prefer: 'count=exact',
      },
    })
    if (!res.ok) {
      const body = await res.text()
      throw new Error(`Failed ${table} fetch at offset ${offset}: ${res.status} ${body.slice(0, 200)}`)
    }
    const page = await res.json()
    all.push(...page)
    if (page.length < PAGE) break
    offset += page.length
  }
  return all
}

const summary = {}
for (const table of TABLES) {
  process.stdout.write(`Exporting ${table}…`)
  const rows = await fetchAll(table)
  const outPath = join(DATA_DIR, OUT_FILES[table])
  writeFileSync(outPath, JSON.stringify(rows, null, 2))
  summary[table] = rows.length
  console.log(` ${rows.length} rows → ${outPath}`)
}

const totalRows = Object.values(summary).reduce((a, b) => a + b, 0)
console.log()
console.log('Summary:')
for (const [t, n] of Object.entries(summary)) console.log(`  ${t.padEnd(14)} ${n}`)
console.log(`  ${'TOTAL'.padEnd(14)} ${totalRows}`)
console.log()
console.log(`Snapshot complete (${new Date().toISOString()}).`)
