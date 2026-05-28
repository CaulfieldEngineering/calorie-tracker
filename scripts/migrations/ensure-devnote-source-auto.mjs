#!/usr/bin/env node
/**
 * Ensure the NocoDB DevNotes `Source` single-select column has `auto`
 * as one of its enum options (devnote #81).
 *
 * Without this, auto-reports from src/lib/errorReporter.ts hit a
 * 422 (unknown select value) and silently no-op — the user never
 * sees the "reported automatically · bug #N" line, and the bug
 * never lands in the table. The reporter's silent-swallow contract
 * (#79) hides the failure.
 *
 * Idempotent: if `auto` is already an option, the script reports
 * "already present" and exits 0 without making any call. Safe to
 * run repeatedly (CI, post-deploy hook, manual).
 *
 * Env: NOCODB_BASE_URL, NOCODB_API_TOKEN, NOCODB_TABLEID_DEVNOTES
 * loaded from .env.local. Run via `node
 * scripts/ensure-devnote-source-auto.mjs`.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))

function loadEnv() {
  // Minimal .env.local parser — avoid pulling in dotenv as a dep
  // for a single-shot script. KEY=VALUE per line, # comments, no
  // multi-line values.
  const path = join(__dirname, '..', '.env.local')
  try {
    const text = readFileSync(path, 'utf8')
    for (const raw of text.split('\n')) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue
      const eq = line.indexOf('=')
      if (eq < 0) continue
      const k = line.slice(0, eq).trim()
      let v = line.slice(eq + 1).trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1)
      }
      if (!(k in process.env)) process.env[k] = v
    }
  } catch (e) {
    console.warn(`[ensure-source-auto] couldn't read .env.local (${e.message}); relying on shell env`)
  }
}

loadEnv()

const BASE = (process.env.NOCODB_BASE_URL ?? '').replace(/\/$/, '')
const TOKEN = process.env.NOCODB_API_TOKEN
const TABLE = process.env.NOCODB_TABLEID_DEVNOTES

if (!BASE || !TOKEN || !TABLE) {
  console.error(
    '[ensure-source-auto] missing env. Need NOCODB_BASE_URL, NOCODB_API_TOKEN, NOCODB_TABLEID_DEVNOTES.',
  )
  process.exit(1)
}

const headers = {
  'xc-token': TOKEN,
  'content-type': 'application/json',
}

async function fetchJson(url, init) {
  const res = await fetch(url, init)
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${url} -> ${res.status}: ${text.slice(0, 500)}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function main() {
  console.log('[ensure-source-auto] fetching table metadata…')
  const tableMeta = await fetchJson(`${BASE}/api/v2/meta/tables/${TABLE}`, { headers })
  const sourceCol = (tableMeta.columns ?? []).find((c) => c.title === 'Source')
  if (!sourceCol) {
    console.error('[ensure-source-auto] no column named "Source" on DevNotes table — aborting.')
    process.exit(2)
  }
  if (sourceCol.uidt !== 'SingleSelect') {
    console.log(
      `[ensure-source-auto] Source column is ${sourceCol.uidt}, not SingleSelect — no enum to extend. Assuming any string value is accepted; nothing to do.`,
    )
    return
  }

  console.log(`[ensure-source-auto] fetching column ${sourceCol.id} options…`)
  const colMeta = await fetchJson(`${BASE}/api/v2/meta/columns/${sourceCol.id}`, { headers })
  const options = colMeta?.colOptions?.options ?? []
  const titles = new Set(options.map((o) => o.title))
  if (titles.has('auto')) {
    console.log('[ensure-source-auto] "auto" already present — no change needed.')
    return
  }

  const nextOrder =
    options.reduce((max, o) => (typeof o.order === 'number' && o.order > max ? o.order : max), 0) + 1
  const updatedOptions = [
    ...options,
    {
      title: 'auto',
      color: '#fef3c7', // warm amber — distinct from manual (blue) and ai (cyan)
      order: nextOrder,
    },
  ]
  console.log(
    `[ensure-source-auto] adding "auto" to options. Existing: ${[...titles].join(', ')}.`,
  )

  // NocoDB v2 column update — PATCH the column with the new options
  // wrapped in colOptions. The server merges options by title; new
  // ones (no id) get fresh ids generated.
  const body = {
    ...colMeta,
    colOptions: { options: updatedOptions },
  }
  await fetchJson(`${BASE}/api/v2/meta/columns/${sourceCol.id}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(body),
  })

  console.log('[ensure-source-auto] PATCH succeeded. Re-fetching to confirm…')
  const after = await fetchJson(`${BASE}/api/v2/meta/columns/${sourceCol.id}`, { headers })
  const afterTitles = (after?.colOptions?.options ?? []).map((o) => o.title)
  console.log(`[ensure-source-auto] options now: ${afterTitles.join(', ')}`)
  if (!afterTitles.includes('auto')) {
    console.error('[ensure-source-auto] "auto" still missing after PATCH — investigate.')
    process.exit(3)
  }
  console.log('[ensure-source-auto] done.')
}

main().catch((err) => {
  console.error('[ensure-source-auto] failed:', err.message ?? err)
  process.exit(4)
})
