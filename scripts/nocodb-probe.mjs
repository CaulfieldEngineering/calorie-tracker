#!/usr/bin/env node
/**
 * Clean diagnostic probe of NocoDB. ONE GET, ONE POST. Documents
 * exactly what comes back. No retries, no breaker, no defensive
 * wrapping — the raw upstream behaviour.
 */
import { readFileSync } from 'node:fs'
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
const FE = process.env.NOCODB_TABLEID_FOODENTRIES
const headers = { 'xc-token': TOKEN, 'content-type': 'application/json' }

function dumpHeaders(res) {
  const keys = [
    'date', 'content-type', 'content-length', 'retry-after',
    'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset',
    'x-plan-limit', 'x-quota-remaining', 'x-quota-reset',
    'server', 'cf-ray', 'via',
  ]
  const out = {}
  for (const k of keys) {
    const v = res.headers.get(k)
    if (v) out[k] = v
  }
  return out
}

// ── GET ──────────────────────────────────────────────────────────────
console.log('================ GET /records?limit=10 ================')
{
  const url = `${BASE}/api/v2/tables/${FE}/records?limit=10`
  console.log(`URL: ${url}`)
  const start = Date.now()
  const res = await fetch(url, { headers })
  const elapsed = Date.now() - start
  console.log(`Status: ${res.status} (${elapsed}ms)`)
  console.log(`Headers: ${JSON.stringify(dumpHeaders(res), null, 2)}`)
  const text = await res.text()
  console.log(`Body (first 600 chars): ${text.slice(0, 600)}`)
  try {
    const json = JSON.parse(text)
    if (Array.isArray(json.list)) {
      console.log(`  → list length: ${json.list.length}`)
      console.log(`  → pageInfo: ${JSON.stringify(json.pageInfo)}`)
    }
  } catch {
    /* not JSON */
  }
}

// ── POST ─────────────────────────────────────────────────────────────
console.log('\n================ POST one row ================')
{
  const url = `${BASE}/api/v2/tables/${FE}/records`
  const row = {
    Title: 'PROBE — delete me',
    Description: 'Diagnostic row from nocodb-probe.mjs (#107 audit)',
    Calories: 1,
    Protein_g: 0,
    Carbs_g: 0,
    Fat_g: 0,
    Meal: 'Snack',
    DateTime: new Date().toISOString().replace('T', ' ').slice(0, 19),
    AI_Confidence: 'low',
  }
  console.log(`URL: ${url}`)
  console.log(`Body: ${JSON.stringify(row)}`)
  const start = Date.now()
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(row),
  })
  const elapsed = Date.now() - start
  console.log(`Status: ${res.status} (${elapsed}ms)`)
  console.log(`Headers: ${JSON.stringify(dumpHeaders(res), null, 2)}`)
  const text = await res.text()
  console.log(`Body: ${text.slice(0, 600)}`)
  // Clean up the probe row if it was actually written.
  try {
    const j = JSON.parse(text)
    const id = j?.Id
    if (typeof id === 'number') {
      const delRes = await fetch(`${BASE}/api/v2/tables/${FE}/records`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ Id: id }),
      })
      console.log(`Cleanup DELETE: ${delRes.status}`)
    }
  } catch {
    /* nothing to clean up */
  }
}
