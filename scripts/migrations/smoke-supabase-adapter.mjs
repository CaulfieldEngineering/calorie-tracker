#!/usr/bin/env node
/**
 * Smoke test the api/_lib/supabase.ts adapter against the live
 * Supabase project. Verifies every public function in the surface:
 *   - listAllRecords + listRecords (count + filter)
 *   - createRecord + getRecord-equivalent + updateRecord + deleteRecord roundtrip
 *   - uploadDataUrl + signed-URL fetch
 *   - attachment refresh on read
 *
 * Cleans up after itself.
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

const {
  listRecords,
  listAllRecords,
  createRecord,
  updateRecord,
  deleteRecord,
  uploadDataUrl,
  tableIds,
} = await import('../api/_lib/supabase.ts')

let failures = 0
async function check(name, fn) {
  process.stdout.write(`${name} … `)
  try {
    await fn()
    console.log('OK')
  } catch (err) {
    failures++
    console.log(`FAIL — ${err.message}`)
  }
}

await check('listAllRecords FoodEntries count', async () => {
  const r = await listAllRecords(tableIds.foodEntries())
  if (r.list.length !== 34) throw new Error(`expected 34 rows, got ${r.list.length}`)
})

await check('listRecords with where filter', async () => {
  const r = await listRecords(tableIds.foodEntries(), {
    where: '(Id,eq,2)',
    limit: 1,
  })
  if (r.list.length !== 1) throw new Error(`expected 1 row, got ${r.list.length}`)
  if (r.list[0].Id !== 2) throw new Error(`expected Id=2, got ${r.list[0].Id}`)
})

await check('listAllRecords ChatHistory count', async () => {
  const r = await listAllRecords(tableIds.chatHistory())
  if (r.list.length !== 206) throw new Error(`expected 206 rows, got ${r.list.length}`)
})

await check('attachment signedUrl refresh on Photos read', async () => {
  const r = await listRecords(tableIds.foodEntries(), {
    where: '(Id,eq,6)',
    limit: 1,
  })
  const photos = r.list[0]?.Photos
  if (!Array.isArray(photos) || photos.length === 0) throw new Error('row #6 has no photos')
  if (!photos[0].signedUrl) throw new Error('signedUrl was not refreshed on read')
  // Verify the URL actually fetches.
  const dl = await fetch(photos[0].signedUrl)
  if (!dl.ok) throw new Error(`signedUrl fetch returned ${dl.status}`)
})

let smokeId = 0
await check('createRecord roundtrip', async () => {
  const created = await createRecord(tableIds.foodEntries(), {
    Title: 'SMOKE — delete me',
    Description: 'adapter smoke test (#112)',
    Calories: 0,
    Protein_g: 0,
    Carbs_g: 0,
    Fat_g: 0,
    Meal: 'Snack',
    DateTime: new Date().toISOString(),
    AI_Confidence: 'low',
  })
  if (typeof created.Id !== 'number') throw new Error('created row has no Id')
  smokeId = created.Id
})

await check('updateRecord patch', async () => {
  const upd = await updateRecord(tableIds.foodEntries(), smokeId, { Calories: 42 })
  if (upd.Calories !== 42) throw new Error(`expected Calories=42 got ${upd.Calories}`)
})

await check('uploadDataUrl + signed fetch', async () => {
  // 1×1 transparent PNG
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg=='
  const meta = await uploadDataUrl(dataUrl, 'smoke')
  if (!meta.path) throw new Error('no path returned')
  if (!meta.signedUrl) throw new Error('no signedUrl returned')
  const dl = await fetch(meta.signedUrl)
  if (!dl.ok) throw new Error(`fetch ${dl.status}`)
  if (dl.headers.get('content-type') !== 'image/png') {
    throw new Error(`unexpected content-type: ${dl.headers.get('content-type')}`)
  }
})

await check('deleteRecord cleanup', async () => {
  await deleteRecord(tableIds.foodEntries(), smokeId)
  const r = await listRecords(tableIds.foodEntries(), {
    where: `(Id,eq,${smokeId})`,
    limit: 1,
  })
  if (r.list.length !== 0) throw new Error('row still exists after delete')
})

console.log(`\n${failures === 0 ? 'ALL OK' : `${failures} FAILED`}`)
if (failures > 0) process.exit(1)
