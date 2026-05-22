#!/usr/bin/env node
/**
 * Import the data/*.json snapshots from export-nocodb.mjs into a
 * freshly-provisioned Supabase project (devnote #111 migration).
 *
 * Prerequisites Joe must complete BEFORE running this:
 *   1. Create a Supabase project at supabase.com (free tier is fine).
 *   2. In the SQL editor, run docs/supabase-schema.sql.
 *   3. In the Supabase dashboard:
 *        - Storage → New bucket → name "attachments" (public off).
 *   4. Get the project URL + service-role key from
 *        Settings → API
 *      and add to .env.local:
 *        SUPABASE_URL=https://<project>.supabase.co
 *        SUPABASE_SERVICE_ROLE_KEY=<service_role_key>
 *      (service-role key is server-only, never expose to client.)
 *
 * Then run:
 *   node scripts/import-supabase.mjs
 *
 * The script:
 *   - Reads each data/*.json snapshot.
 *   - Inserts in batches of 100 (PostgREST default cap is 1000;
 *     100 keeps payloads small + lets us recover from one bad row).
 *   - Preserves Ids so existing references (FoodEntries.Id used by
 *     update_food_entry tool calls in chat history) stay valid.
 *   - On any insert error, logs the row + continues — partial
 *     import is better than total failure.
 *
 * After successful import, run the setval() statements at the
 * bottom of docs/supabase-schema.sql in the SQL editor so future
 * inserts don't collide with imported Ids.
 *
 * NOTE: this script does NOT re-upload attachment images. The
 * NocoDB Attachment column metadata (with NocoDB signedUrl) is
 * imported as-is into the Photos / Attachments / Attachment
 * columns. A separate migrate-attachments.mjs handles that
 * (rehydrate each path from NocoDB storage, re-upload to
 * Supabase Storage, rewrite metadata).
 */
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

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

const URL = process.env.SUPABASE_URL
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!URL || !KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local')
  console.error('Complete the prerequisites at the top of this script first.')
  process.exit(2)
}

const TABLES = [
  // Order matters: parent rows first if any FK relations existed.
  // None here, so order is arbitrary — chosen by size (smallest first
  // so a partial import still gets the small tables in cleanly).
  { table: 'Meals',       file: 'meals.json' },
  { table: 'DevNotes',    file: 'dev-notes.json' },
  { table: 'FoodEntries', file: 'food-entries.json' },
  { table: 'ChatHistory', file: 'chat-history.json' },
]

const BATCH = 100

async function insertBatch(table, rows) {
  // PostgREST endpoint: POST /rest/v1/<Table>. Quote the table to
  // preserve PascalCase. Prefer return=minimal so we don't echo
  // back the inserted rows (saves bandwidth).
  const url = `${URL}/rest/v1/${encodeURIComponent(table)}`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: KEY,
      authorization: `Bearer ${KEY}`,
      'content-type': 'application/json',
      prefer: 'return=minimal,resolution=ignore-duplicates',
    },
    body: JSON.stringify(rows),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`${res.status}: ${text.slice(0, 500)}`)
  }
}

async function importTable({ table, file }) {
  const path = join(__dirname, '..', 'data', file)
  if (!existsSync(path)) {
    console.error(`SKIP ${table} — ${file} missing (run export-nocodb.mjs first)`)
    return
  }
  console.log(`\n=== ${table} (from ${file}) ===`)
  const rows = JSON.parse(readFileSync(path, 'utf8'))
  if (!Array.isArray(rows)) {
    console.error(`  ${file} is not an array — skipping`)
    return
  }
  if (rows.length === 0) {
    console.log('  (empty)')
    return
  }
  let inserted = 0
  let failed = 0
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH)
    try {
      await insertBatch(table, batch)
      inserted += batch.length
      process.stdout.write(`  batch ${Math.floor(i / BATCH) + 1}: ${batch.length} OK (total ${inserted})\n`)
    } catch (err) {
      failed += batch.length
      console.error(`  batch ${Math.floor(i / BATCH) + 1}: FAILED — ${err.message}`)
    }
  }
  console.log(`  imported ${inserted}/${rows.length} (${failed} failed)`)
}

console.log('JSON → Supabase import (devnote #111)')
console.log(`target: ${URL}`)
for (const t of TABLES) {
  try {
    await importTable(t)
  } catch (err) {
    console.error(`  FATAL: ${err.message}`)
  }
}
console.log('\nDone. Next: run the setval() block at the bottom of docs/supabase-schema.sql in the Supabase SQL editor.')
