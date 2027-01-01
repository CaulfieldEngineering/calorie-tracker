/**
 * The app's own store: one SQLite file and a folder of photos.
 *
 * Rows are JSON documents (table, Id, json). Filters use the `where` grammar the handlers already speak and are evaluated
 * here; the data is one person's diary, so this is plenty.
 *
 * Two things keep an entry from being lost or doubled:
 *  - a request that carries a key (see requests.ts) makes each row once, however often it is sent again;
 *  - a deleted row is kept in the `deleted` table.
 */
import { DatabaseSync } from 'node:sqlite'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { nextMade } from './requests.ts'

const DATA_DIR = process.env.CAL_DATA_DIR || join(process.cwd(), 'data')
mkdirSync(DATA_DIR, { recursive: true })
mkdirSync(join(DATA_DIR, 'files'), { recursive: true })

let _db: DatabaseSync | null = null
export function db(): DatabaseSync {
  if (_db) return _db
  _db = new DatabaseSync(join(DATA_DIR, 'tracker.sqlite'))
  _db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS rows (tbl TEXT NOT NULL, id INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (tbl, id));
    CREATE TABLE IF NOT EXISTS seq (tbl TEXT PRIMARY KEY, last INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS deleted (tbl TEXT NOT NULL, id INTEGER NOT NULL, json TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS made (key TEXT NOT NULL, n INTEGER NOT NULL, tbl TEXT NOT NULL, id INTEGER NOT NULL, PRIMARY KEY (key, n));
    CREATE TABLE IF NOT EXISTS done (key TEXT PRIMARY KEY, status INTEGER NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS model_use (at TEXT NOT NULL, model TEXT, tokens_in INTEGER, tokens_out INTEGER, cost REAL, ms INTEGER, photo INTEGER);
  `)
  return _db
}

export class NotFound extends Error {}

export interface SupaAuth {
  apikey: string
  authorization: string
}

export function getAuthHeadersFromRequest(_req?: unknown): SupaAuth {
  void _req
  return { apikey: 'local', authorization: 'local' }
}

export function getServerCircuitState(): { open: boolean; openUntil: number } {
  return { open: false, openUntil: 0 }
}

export interface NocoListParams {
  where?: string
  sort?: string
  limit?: number
  offset?: number
}

export interface NocoAttachmentMeta {
  url?: string
  signedUrl?: string
  title?: string
  mimetype?: string
  size?: number
  width?: number
  height?: number
  id?: string
  thumbnails?: Record<string, { signedUrl?: string; url?: string }>
  path?: string
}

/* ── where / sort ─────────────────────────────────────────────────── */

interface Clause {
  col: string
  op: string
  val: string
  exactDate: boolean
}

function parseWhere(where: string): Clause[] {
  const out: Clause[] = []
  if (!where) return out
  for (const raw of where.split('~and')) {
    const m = raw.trim().match(/^\((.+)\)$/)
    if (!m) continue
    const parts = m[1].split(',')
    if (parts.length < 3) continue
    const col = parts[0].trim()
    const op = parts[1].trim()
    let exactDate = false
    let val: string
    if (parts[2].trim() === 'exactDate' && parts.length >= 4) {
      val = parts.slice(3).join(',').trim()
      exactDate = true
    } else val = parts.slice(2).join(',').trim()
    out.push({ col, op, val, exactDate })
  }
  return out
}

function asTime(v: unknown): number | null {
  if (typeof v !== 'string') return null
  if (!/^\d{4}-\d{2}-\d{2}/.test(v)) return null
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : null
}

function matches(row: Record<string, unknown>, c: Clause): boolean {
  const cell = row[c.col]
  if (c.op === 'null') return cell === null || cell === undefined || cell === ''
  if (c.op === 'notnull') return !(cell === null || cell === undefined || cell === '')
  if (c.op === 'like' || c.op === 'ilike') {
    const esc = c.val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')
    return new RegExp(`^${esc}$`, 'i').test(String(cell ?? ''))
  }
  let val = c.val
  if (c.exactDate && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
    val = c.op === 'le' || c.op === 'gt' ? `${val}T23:59:59.999+00:00` : `${val}T00:00:00+00:00`
  }
  const ct = asTime(cell)
  const vt = asTime(val)
  let a: number | string
  let b: number | string
  if (ct !== null && vt !== null) {
    a = ct
    b = vt
  } else if (typeof cell === 'number' || (cell !== null && cell !== '' && !isNaN(Number(cell)) && !isNaN(Number(val)))) {
    a = Number(cell)
    b = Number(val)
  } else {
    a = String(cell ?? '')
    b = val
  }
  switch (c.op) {
    case 'eq':
      return a === b
    case 'neq':
    case 'not':
      return a !== b
    case 'gt':
      return a > b
    case 'ge':
      return a >= b
    case 'lt':
      return a < b
    case 'le':
      return a <= b
    default:
      return a === b
  }
}

function sortRows(rows: Record<string, unknown>[], sort?: string): void {
  if (!sort) return
  const keys = sort
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('-') ? { k: s.slice(1), d: -1 } : { k: s, d: 1 }))
  rows.sort((x, y) => {
    for (const { k, d } of keys) {
      const a = x[k]
      const b = y[k]
      if (a === b) continue
      if (a === null || a === undefined) return 1
      if (b === null || b === undefined) return -1
      const at = asTime(a)
      const bt = asTime(b)
      if (at !== null && bt !== null) return (at - bt) * d
      if (typeof a === 'number' && typeof b === 'number') return (a - b) * d
      return String(a) < String(b) ? -d : d
    }
    return 0
  })
}

export function escapeLikeValue(value: string): string {
  return value.replace(/[(),~]/g, '%').replace(/%{2,}/g, '%')
}

/* ── photos ── A photo's address carries a signature, since an <img> cannot send the device key. ── */

const fileSig = (path: string) => createHmac('sha256', process.env.DEVICE_KEY_SECRET ?? '').update(`ct-file-v1:${path}`).digest('base64url').slice(0, 32)
export const fileUrl = (path: string) => `/files/${path.split('/').map(encodeURIComponent).join('/')}?k=${fileSig(path)}`
export function filePath(path: string): string {
  const base = join(DATA_DIR, 'files'), full = resolve(base, path)
  if (!full.startsWith(base + sep)) throw new Error('not a photo of this app')
  return full
}
export function fileAllowed(path: string, k: string | null): boolean {
  const want = Buffer.from(fileSig(path))
  const got = Buffer.from(k ?? '')
  return want.length === got.length && timingSafeEqual(want, got)
}

const PHOTO_COLS = ['Photos', 'Attachments', 'Attachment']
/** Photos are stored by path; the address is written fresh on every read. */
function withPhotoUrls(row: Record<string, unknown>): Record<string, unknown> {
  for (const c of PHOTO_COLS) {
    let v = row[c]
    if (typeof v === 'string' && v.startsWith('[')) { try { v = JSON.parse(v) } catch { continue } }
    if (!Array.isArray(v)) continue
    row[c] = v.map((p) => {
      if (!p || typeof p !== 'object' || typeof (p as NocoAttachmentMeta).path !== 'string') return p
      const { url: _u, signedUrl: _s, ...rest } = p as NocoAttachmentMeta
      void _u; void _s
      return { ...rest, signedUrl: fileUrl(rest.path as string) }
    })
  }
  return row
}

/* ── storage ──────────────────────────────────────────────────────── */

function allRows(table: string): Record<string, unknown>[] {
  const stmt = db().prepare('SELECT json FROM rows WHERE tbl = ?')
  return (stmt.all(table) as { json: string }[]).map((r) => withPhotoUrls(JSON.parse(r.json)))
}

function nextId(table: string): number {
  const d = db()
  const row = d.prepare('SELECT last FROM seq WHERE tbl = ?').get(table) as { last: number } | undefined
  const max = (d.prepare('SELECT COALESCE(MAX(id),0) AS m FROM rows WHERE tbl = ?').get(table) as { m: number }).m
  const next = Math.max(row?.last ?? 0, max) + 1
  d.prepare('INSERT INTO seq (tbl,last) VALUES (?,?) ON CONFLICT(tbl) DO UPDATE SET last = excluded.last').run(table, next)
  return next
}

export function getRow(table: string, id: number): Record<string, unknown> | undefined {
  const r = db().prepare('SELECT json FROM rows WHERE tbl = ? AND id = ?').get(table, id) as { json: string } | undefined
  return r ? withPhotoUrls(JSON.parse(r.json)) : undefined
}

/** Used by the import script: write a row with its own Id. */
export function putRow(table: string, row: Record<string, unknown>): void {
  const id = Number(row.Id)
  db().prepare('INSERT OR REPLACE INTO rows (tbl,id,json) VALUES (?,?,?)').run(table, id, JSON.stringify(row))
  const cur = db().prepare('SELECT last FROM seq WHERE tbl = ?').get(table) as { last: number } | undefined
  if (!cur || cur.last < id) {
    db().prepare('INSERT INTO seq (tbl,last) VALUES (?,?) ON CONFLICT(tbl) DO UPDATE SET last = excluded.last').run(table, id)
  }
}

function page(list: unknown[], total: number, limit: number | undefined, offset: number) {
  const size = limit ?? list.length
  return {
    totalRows: total,
    page: size > 0 ? Math.floor(offset / size) + 1 : 1,
    pageSize: size,
    isFirstPage: offset === 0,
    isLastPage: offset + list.length >= total,
  }
}

export async function listRecords<T = unknown>(table: string, params: NocoListParams = {}, _auth?: SupaAuth) {
  void _auth
  const clauses = parseWhere(params.where ?? '')
  const rows = allRows(table).filter((r) => clauses.every((c) => matches(r, c)))
  sortRows(rows, params.sort)
  const offset = params.offset ?? 0
  const sliced = params.limit ? rows.slice(offset, offset + params.limit) : rows.slice(offset)
  return { list: sliced as T[], pageInfo: page(sliced, rows.length, params.limit, offset) }
}

export async function listAllRecords<T = unknown>(table: string, params: Omit<NocoListParams, 'offset'> = {}, _auth?: SupaAuth) {
  const r = await listRecords<T>(table, { ...params, limit: undefined, offset: 0 }, _auth)
  return { ...r, pagesFetched: 1 }
}

const NOW_COLS: Record<string, string[]> = {
  FoodEntries: ['CreatedAt', 'UpdatedAt'],
  ChatHistory: ['CreatedAt'],
  DevNotes: ['CreatedAt'],
  Meals: ['CreatedAt', 'UpdatedAt'],
}

export async function createRecord<T = unknown>(table: string, record: Record<string, unknown>, _auth?: SupaAuth): Promise<T> {
  void _auth
  const slot = nextMade()
  if (slot) {
    const made = db().prepare('SELECT tbl, id FROM made WHERE key = ? AND n = ?').get(slot.key, slot.n) as { tbl: string; id: number } | undefined
    const cur = made?.tbl === table ? getRow(table, made.id) : undefined
    if (cur) return cur as T
  }
  const now = new Date().toISOString()
  const row: Record<string, unknown> = { ...record }
  for (const c of NOW_COLS[table] ?? []) if (row[c] === undefined) row[c] = now
  db().exec('BEGIN IMMEDIATE')
  try {
    row.Id = row.Id !== undefined && row.Id !== null ? Number(row.Id) : nextId(table)
    putRow(table, row)
    if (slot) db().prepare('INSERT OR REPLACE INTO made (key,n,tbl,id) VALUES (?,?,?,?)').run(slot.key, slot.n, table, Number(row.Id))
    db().exec('COMMIT')
  } catch (e) {
    db().exec('ROLLBACK')
    throw e
  }
  return withPhotoUrls(row) as T
}

export async function updateRecord<T = unknown>(table: string, id: number, patch: Record<string, unknown>, _auth?: SupaAuth): Promise<T> {
  void _auth
  const cur = db().prepare('SELECT json FROM rows WHERE tbl = ? AND id = ?').get(table, id) as { json: string } | undefined
  if (!cur) throw new NotFound(`${table} ${id} not found`)
  const { Id: _i, ...rest } = patch
  void _i
  const row = { ...JSON.parse(cur.json), ...rest, Id: id }
  if ((NOW_COLS[table] ?? []).includes('UpdatedAt')) row.UpdatedAt = new Date().toISOString()
  putRow(table, row)
  return withPhotoUrls(row) as T
}

/** What one field held in the rows that were deleted. */
export const deletedValues = (table: string, field: string): string[] =>
  (db().prepare('SELECT json_extract(json, ?) v FROM deleted WHERE tbl = ?').all(`$.${field}`, table) as { v: unknown }[]).map((r) => r.v).filter((v): v is string => typeof v === 'string' && !!v)

export async function deleteRecord(table: string, id: number, _auth?: SupaAuth): Promise<void> {
  void _auth
  db().prepare('INSERT INTO deleted (tbl,id,json,at) SELECT tbl,id,json,? FROM rows WHERE tbl = ? AND id = ?').run(new Date().toISOString(), table, id)
  db().prepare('DELETE FROM rows WHERE tbl = ? AND id = ?').run(table, id)
}

export const tableIds = {
  foodEntries: () => 'FoodEntries',
  chatHistory: () => 'ChatHistory',
  devNotes: () => 'DevNotes',
  meals: () => 'Meals',
}

export async function uploadDataUrl(dataUrl: string, storagePath = 'chat-attachments', _auth?: SupaAuth): Promise<NocoAttachmentMeta> {
  void _auth
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) throw new Error('not a data URL')
  const [, mimetype, base64] = match
  const buffer = Buffer.from(base64, 'base64')
  const ext = (mimetype.split('/')[1]?.split('+')[0] || 'bin').replace(/[^a-z0-9]/gi, '')
  const dir = storagePath.replace(/[^a-zA-Z0-9_-]/g, '')
  const filename = `${dir}/chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
  const full = join(DATA_DIR, 'files', filename)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, buffer)
  return { path: filename, title: filename.split('/').pop() ?? filename, mimetype, size: buffer.byteLength, signedUrl: fileUrl(filename) }
}
