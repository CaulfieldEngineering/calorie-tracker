#!/usr/bin/env node
/**
 * Export every row from every NocoDB table we use into local JSON
 * snapshots (devnote #111 — Supabase migration prep).
 *
 * Writes:
 *   data/food-entries.json
 *   data/chat-history.json
 *   data/dev-notes.json
 *   data/meals.json
 *
 * data/ is gitignored — contains personal food + chat history.
 * Run once, snapshot stays local until import-supabase.mjs picks it up.
 *
 * Paginates 100 rows at a time (NocoDB's hard cap). Light pacing
 * delay so we don't trip the 5 req/s rate limit while doing the
 * export — even if the live app is also hitting NocoDB.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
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

const BASE = process.env.NOCODB_BASE_URL.replace(/\/$/, '')
const TOKEN = process.env.NOCODB_API_TOKEN
const headers = { 'xc-token': TOKEN }

const TABLES = [
  { name: 'food-entries', id: process.env.NOCODB_TABLEID_FOODENTRIES, sort: 'Id' },
  { name: 'chat-history', id: process.env.NOCODB_TABLEID_CHATHISTORY, sort: 'Id' },
  { name: 'dev-notes', id: process.env.NOCODB_TABLEID_DEVNOTES, sort: 'Id' },
  { name: 'meals', id: process.env.NOCODB_TABLEID_MEALS, sort: 'Id' },
]

const PAGE_SIZE = 100
const PACING_MS = 250 // ~4 req/s — matches the in-app limiter

async function getJson(url) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(url, { headers })
    if (res.ok) return res.json()
    if (res.status === 429 && attempt < 5) {
      const ra = res.headers.get('retry-after')
      const delay = Math.max(1500, (ra ? parseInt(ra, 10) * 1000 : 0) + 500)
      console.error(`  429 — sleeping ${delay}ms (attempt ${attempt})`)
      await new Promise((r) => setTimeout(r, delay))
      continue
    }
    throw new Error(`${res.status}: ${await res.text()}`)
  }
  throw new Error('exhausted retries')
}

async function exportTable({ name, id, sort }) {
  if (!id) {
    console.error(`SKIP ${name} — env var NOCODB_TABLEID_* not set`)
    return
  }
  console.log(`\n=== ${name} (${id}) ===`)
  const rows = []
  for (let page = 1; page <= 100; page++) {
    const offset = (page - 1) * PAGE_SIZE
    const url = `${BASE}/api/v2/tables/${id}/records?limit=${PAGE_SIZE}&offset=${offset}&sort=${sort}`
    const json = await getJson(url)
    const list = json.list ?? []
    rows.push(...list)
    process.stdout.write(`  page ${page}: ${list.length} rows (total ${rows.length})`)
    if (json.pageInfo?.isLastPage) {
      process.stdout.write(' [last]\n')
      break
    }
    process.stdout.write('\n')
    if (list.length === 0) break
    await new Promise((r) => setTimeout(r, PACING_MS))
  }
  const outDir = join(__dirname, '..', 'data')
  mkdirSync(outDir, { recursive: true })
  const outPath = join(outDir, `${name}.json`)
  writeFileSync(outPath, JSON.stringify(rows, null, 2))
  console.log(`  wrote ${rows.length} rows → ${outPath}`)
}

console.log('NocoDB → JSON export (devnote #111)')
console.log(`base: ${BASE}`)
for (const t of TABLES) {
  try {
    await exportTable(t)
  } catch (err) {
    console.error(`  FAILED: ${err.message}`)
  }
  await new Promise((r) => setTimeout(r, PACING_MS))
}
console.log('\nDone. Snapshots in data/. Run scripts/import-supabase.mjs once SUPABASE_* env vars are set.')
