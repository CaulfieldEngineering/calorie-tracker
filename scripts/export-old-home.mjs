// Saves everything the old home (Vercel + Supabase) holds, through its own API, without changing anything there.
// Every request is a GET. Rows are kept exactly as the source gives them; each referenced photo is downloaded beside them.
//   node scripts/export-old-home.mjs --base <https://old-address> --token-file <file> --out <folder>
// Writes <out>/<table>.json, <out>/files/<path>, <out>/report.json (counts only). Exit 1 when a count does not agree.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined }
const BASE = arg('base')?.replace(/\/$/, ''), OUT = arg('out'), TOKEN_FILE = arg('token-file')
if (!BASE || !OUT || !TOKEN_FILE) { console.error('--base, --token-file and --out are needed'); process.exit(2) }
const headers = { 'x-agent-token': readFileSync(TOKEN_FILE, 'utf8').trim() }
const get = async (p) => {
  const r = await fetch(BASE + p, { headers })
  if (!r.ok) throw new Error(`${p} answered ${r.status}`)
  return r.json()
}
export const attachmentsOf = (v) => {
  if (typeof v === 'string') { try { v = JSON.parse(v) } catch { return [] } }
  return Array.isArray(v) ? v.filter((a) => a && typeof a === 'object') : []
}
const TABLES = { FoodEntries: ['/api/entries', 'Photos'], Meals: ['/api/meals', 'Photos'], ChatHistory: ['/api/chathistory', 'Attachments'], DevNotes: ['/api/devnotes', 'Attachment'], WeightSamples: ['/api/weights', null] }

mkdirSync(OUT, { recursive: true })
const report = { at: new Date().toISOString(), tables: {}, photos: { referenced: 0, saved: 0, missing: [] }, ok: true }
const photos = new Map()
for (const [table, [path, col]] of Object.entries(TABLES)) {
  const a = await get(path), again = await get(path)
  const ids = (x) => x.list.map((r) => r.Id).sort((m, n) => m - n).join()
  const total = a.pageInfo?.totalRows ?? null
  const ok = new Set(a.list.map((r) => r.Id)).size === a.list.length && ids(a) === ids(again) && (total === null || total === a.list.length)
  report.tables[table] = { rows: a.list.length, sourceTotal: total, sameOnSecondRead: ids(a) === ids(again), ok }
  report.ok &&= ok
  writeFileSync(join(OUT, `${table}.json`), JSON.stringify(a.list))
  if (col) for (const r of a.list) for (const p of attachmentsOf(r[col])) {
    const url = p.signedUrl || p.url
    const key = p.path || (url ? new URL(url, BASE).pathname.split('/').pop() : null)
    if (key) photos.set(key, { url, size: p.size, table, id: r.Id })
  }
}
writeFileSync(join(OUT, 'Settings.json'), JSON.stringify(await get('/api/settings')))
report.photos.referenced = photos.size
report.photos.sha256 = {}
for (const [key, p] of photos) {
  const file = join(OUT, 'files', normalize(key))
  if (!file.startsWith(join(OUT, 'files'))) { report.photos.missing.push({ table: p.table, id: p.id, why: 'odd path' }); continue }
  try {
    if (!existsSync(file)) {
      const r = await fetch(new URL(p.url, BASE))
      if (!r.ok) throw new Error(`answered ${r.status}`)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, Buffer.from(await r.arrayBuffer()))
    }
    const b = readFileSync(file)
    if (p.size && p.size !== b.length) throw new Error(`size ${b.length}, expected ${p.size}`)
    report.photos.sha256[key] = createHash('sha256').update(b).digest('hex')
    report.photos.saved++
  } catch (e) { report.photos.missing.push({ table: p.table, id: p.id, why: e.message }) }
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 1))
console.log(JSON.stringify({ ...report, photos: { ...report.photos, sha256: undefined, missing: report.photos.missing.length, why: [...new Set(report.photos.missing.map((m) => `${m.table}: ${m.why}`))] } }, null, 1))
process.exitCode = report.ok ? 0 : 1
