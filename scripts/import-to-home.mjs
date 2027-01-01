// Brings a saved export (scripts/export-old-home.mjs) into the home server's store, keeping every row's own Id, and
// compares the two row by row. Run it again with a newer export and only what differs is written.
//   node scripts/import-to-home.mjs --from <export folder> --data <data folder> [--check]
// --check compares and writes nothing. Exit 1 when anything differs at the end. Prints counts and Ids, never contents.
// A row changed in the new home after an import is never overwritten: it is listed as "changed here".
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined }
const FROM = arg('from'), DATA = arg('data'), CHECK = process.argv.includes('--check')
if (!FROM || !DATA) { console.error('--from and --data are needed'); process.exit(2) }
const PHOTOS = { FoodEntries: 'Photos', Meals: 'Photos', ChatHistory: 'Attachments', DevNotes: 'Attachment' }
const DROP = new Set(['user_id', 'lbs'])

/** A row as the new home keeps it: the same fields, without the old account's id and without photo addresses that expire. */
export function rowFor(table, row) {
  const out = {}
  for (const [k, v] of Object.entries(row)) if (!DROP.has(k)) out[k] = v
  const col = PHOTOS[table]
  if (col && Array.isArray(out[col])) out[col] = out[col].map(({ url: _u, signedUrl: _s, ...p }) => ({ ...p, path: p.path ?? new URL(_s ?? _u).pathname.split('/').pop() }))
  return out
}
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v
const text = (v) => JSON.stringify(sorted(v))
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

mkdirSync(join(DATA, 'files'), { recursive: true })
const db = new DatabaseSync(join(DATA, 'tracker.sqlite'))
db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS rows (tbl TEXT NOT NULL, id INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (tbl, id));
  CREATE TABLE IF NOT EXISTS seq (tbl TEXT PRIMARY KEY, last INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS imported (tbl TEXT NOT NULL, id INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (tbl, id));`)
let bad = 0
for (const table of ['FoodEntries', 'Meals', 'ChatHistory', 'DevNotes', 'WeightSamples']) {
  const src = new Map(JSON.parse(readFileSync(join(FROM, `${table}.json`), 'utf8')).map((r) => [Number(r.Id), text(rowFor(table, r))]))
  const load = (t) => new Map(db.prepare(`SELECT id, json FROM ${t} WHERE tbl = ?`).all(table).map((r) => [r.id, text(JSON.parse(r.json))]))
  const was = load('imported')
  let here = load('rows')
  const changedHere = []
  if (!CHECK) {
    db.exec('BEGIN IMMEDIATE')
    for (const [id, json] of src) {
      const cur = here.get(id)
      if (was.has(id) && cur !== was.get(id)) { changedHere.push(id); continue }
      if (!was.has(id) && cur !== undefined && cur !== json) { changedHere.push(id); continue }
      db.prepare('INSERT OR REPLACE INTO rows (tbl,id,json) VALUES (?,?,?)').run(table, id, json)
      db.prepare('INSERT OR REPLACE INTO imported (tbl,id,json) VALUES (?,?,?)').run(table, id, json)
    }
    // Deleted in the old home since the last import, and untouched here: gone here too.
    for (const [id, json] of was) if (!src.has(id) && here.get(id) === json) {
      db.prepare('DELETE FROM rows WHERE tbl = ? AND id = ?').run(table, id)
      db.prepare('DELETE FROM imported WHERE tbl = ? AND id = ?').run(table, id)
    }
    const max = Math.max(0, ...src.keys())
    db.prepare('INSERT INTO seq (tbl,last) VALUES (?,?) ON CONFLICT(tbl) DO UPDATE SET last = MAX(last, excluded.last)').run(table, max)
    db.exec('COMMIT')
    here = load('rows')
  }
  const missing = [...src.keys()].filter((id) => !here.has(id))
  const differ = [...src].filter(([id, j]) => here.has(id) && here.get(id) !== j).map(([id]) => id)
  const extra = [...here.keys()].filter((id) => !src.has(id))
  bad += missing.length + differ.length
  console.log(`${table}: old ${src.size}, new ${here.size}, missing ${missing.length}, different ${differ.length}${differ.length ? ` (${differ.slice(0, 20)})` : ''}, only in the new ${extra.length}${changedHere.length ? `, changed here ${changedHere}` : ''}`)
}
let photos = 0, photoBad = 0
const walk = (d) => existsSync(d) ? readdirSync(d).flatMap((n) => { const f = join(d, n); return statSync(f).isDirectory() ? walk(f) : [f] }) : []
for (const f of walk(join(FROM, 'files'))) {
  const to = join(DATA, 'files', relative(join(FROM, 'files'), f))
  if (!CHECK && !existsSync(to)) { mkdirSync(dirname(to), { recursive: true }); copyFileSync(f, to) }
  photos++
  if (!existsSync(to) || sha(to) !== sha(f)) photoBad++
}
console.log(`photos: ${photos}, missing or different ${photoBad}`)
db.close()
console.log(bad + photoBad ? 'NOT THE SAME' : 'THE SAME')
process.exit(bad + photoBad ? 1 : 0)
