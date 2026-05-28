#!/usr/bin/env node
/**
 * Migrate attachment files from NocoDB Storage → Supabase Storage
 * (#112 migration). Walks rows with Photos / Attachments columns
 * (FoodEntries, ChatHistory; DevNotes has none in the snapshot),
 * downloads each file from NocoDB using a FRESH signedUrl (snapshot
 * signedUrls have expired), uploads to Supabase Storage's
 * `attachments` bucket, and PATCHes the row in Supabase with the
 * new path metadata.
 *
 * Idempotent: rows where every attachment already has a `path` that
 * starts with the migrated-prefix get skipped.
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

const NOCO_BASE = process.env.NOCODB_BASE_URL.replace(/\/$/, '')
const NOCO_TOKEN = process.env.NOCODB_API_TOKEN
const NOCO_TABLES = {
  FoodEntries: process.env.NOCODB_TABLEID_FOODENTRIES,
  ChatHistory: process.env.NOCODB_TABLEID_CHATHISTORY,
}
const SUPA_URL = process.env.SUPABASE_URL.replace(/\/$/, '')
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const BUCKET = 'attachments'
const MIGRATED_PREFIX = 'migrated/'

const supaHeaders = { apikey: SUPA_KEY, authorization: `Bearer ${SUPA_KEY}` }
const nocoHeaders = { 'xc-token': NOCO_TOKEN }

async function freshNocoRow(table, id) {
  const url = `${NOCO_BASE}/api/v2/tables/${NOCO_TABLES[table]}/records?where=(Id,eq,${id})&limit=1`
  const res = await fetch(url, { headers: nocoHeaders })
  if (!res.ok) throw new Error(`NocoDB read ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const json = await res.json()
  return json.list?.[0]
}

async function uploadToSupabase(buffer, mimetype, filename) {
  const path = `${MIGRATED_PREFIX}${filename}`
  const res = await fetch(`${SUPA_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { ...supaHeaders, 'content-type': mimetype, 'cache-control': 'max-age=3600' },
    body: buffer,
  })
  if (!res.ok) throw new Error(`Supabase upload ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return path
}

async function migrateOneAttachment(att, nocoRowSignedAtt) {
  // Use the FRESH signedUrl from the freshly-fetched NocoDB row.
  // Snapshot signedUrls are hours stale and 403.
  const signedUrl = nocoRowSignedAtt?.signedUrl ?? att.signedUrl
  if (!signedUrl) throw new Error('no signedUrl on attachment')
  const dl = await fetch(signedUrl)
  if (!dl.ok) throw new Error(`download ${dl.status} for ${signedUrl.slice(0, 80)}`)
  const buffer = Buffer.from(await dl.arrayBuffer())
  const mimetype = att.mimetype ?? dl.headers.get('content-type') ?? 'application/octet-stream'
  const ext = (att.title?.split('.').pop() ?? mimetype.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '')
  const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
  const path = await uploadToSupabase(buffer, mimetype, filename)
  return {
    path,
    title: att.title ?? filename,
    mimetype,
    size: buffer.byteLength,
    width: att.width,
    height: att.height,
  }
}

async function migrateTable(table, column) {
  console.log(`\n=== ${table}.${column} ===`)
  // Pull all rows with non-null column from Supabase
  const res = await fetch(
    `${SUPA_URL}/rest/v1/${table}?select=Id,${column}&${column}=not.is.null&limit=1000`,
    { headers: supaHeaders },
  )
  if (!res.ok) {
    console.error(`  list FAILED: ${res.status} ${(await res.text()).slice(0, 200)}`)
    return
  }
  const rows = await res.json()
  console.log(`  ${rows.length} rows have non-null ${column}`)

  let migrated = 0
  let skipped = 0
  let failed = 0
  for (const row of rows) {
    let atts = row[column]
    if (typeof atts === 'string') {
      try { atts = JSON.parse(atts) } catch { atts = null }
    }
    const list = Array.isArray(atts) ? atts : atts ? [atts] : []
    if (list.length === 0) {
      skipped++
      continue
    }
    if (list.every((a) => typeof a?.path === 'string' && a.path.startsWith(MIGRATED_PREFIX))) {
      // Already migrated.
      skipped++
      continue
    }
    try {
      // Fetch a fresh NocoDB row so signedUrls aren't expired.
      const fresh = await freshNocoRow(table, row.Id)
      const freshAtts = fresh ? fresh[column] : null
      const freshList = Array.isArray(freshAtts) ? freshAtts : []
      const out = []
      for (let i = 0; i < list.length; i++) {
        const att = list[i]
        const freshAtt = freshList[i]
        const newMeta = await migrateOneAttachment(att, freshAtt)
        out.push(newMeta)
      }
      // PATCH the row with the new metadata.
      const patch = await fetch(`${SUPA_URL}/rest/v1/${table}?Id=eq.${row.Id}`, {
        method: 'PATCH',
        headers: { ...supaHeaders, 'content-type': 'application/json', prefer: 'return=minimal' },
        body: JSON.stringify({ [column]: out }),
      })
      if (!patch.ok) throw new Error(`patch ${patch.status}: ${(await patch.text()).slice(0, 200)}`)
      migrated++
      process.stdout.write(`  row #${row.Id}: ${out.length} att migrated\n`)
    } catch (err) {
      failed++
      console.error(`  row #${row.Id}: FAILED — ${err.message}`)
    }
    // Pace ourselves — NocoDB free tier is 5 req/s, we're hitting it
    // for the fresh-row reads.
    await new Promise((r) => setTimeout(r, 250))
  }
  console.log(`  migrated=${migrated} skipped=${skipped} failed=${failed}`)
}

console.log('NocoDB Storage → Supabase Storage migration (#112)')
await migrateTable('FoodEntries', 'Photos')
await migrateTable('ChatHistory', 'Attachments')
console.log('\nDone.')
