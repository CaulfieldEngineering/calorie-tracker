/**
 * Water drunk, in ml. A row is either one added here (app, chat, command line; no HKUUID) or a reading Apple Health holds
 * from elsewhere, such as a bottle (HKUUID set). The phone writes the first kind to Apple Health and mirrors the second here.
 *
 * GET    /api/water?from=YYYY-MM-DD&to=YYYY-MM-DD&offsetMinutes=N   oldest first, each with `oz`; `read` is when the phone last looked
 * POST   /api/water          { oz | ml, date (ISO), source? }
 * PUT    /api/water/health   { from, to (ISO moments), samples: [{ uuid, date, ml, source }] }: what Apple Health holds in that
 *                            span, whole. A reading that is not in it any more goes; an edited one arrives as a new one.
 * DELETE /api/water/:id      only one added here; a reading from Apple Health is deleted there
 */
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { ML_PER_OZ, ozOf } from '../../src/lib/water-steps.ts'
import { requireAccess } from './api/access.ts'
import { localDayToUtcRange } from './api/time.ts'
import { createRecord, deleteRecord, listAllRecords, updateRecord } from './store.ts'

const TABLE = 'Water', READ = 'WaterRead'
export interface WaterRow { Id: number; Date: string; Ml: number; Source?: string | null; HKUUID?: string | null; [k: string]: unknown }
export const allWater = async () => (await listAllRecords<WaterRow>(TABLE)).list.sort((a, b) => a.Date.localeCompare(b.Date))
export const withOz = (r: WaterRow) => ({ ...r, oz: Math.round(ozOf(Number(r.Ml)) * 10) / 10 })
const moment = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null)
const mlOf = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n <= 6000 ? Math.round(n * 100) / 100 : null }

export async function addWater(ml: number, date: string, source: string): Promise<WaterRow> {
  return createRecord<WaterRow>(TABLE, { Date: date, Ml: ml, Source: source, HKUUID: null })
}
/** Removes one added here; null when there is none, false when Apple Health owns it. */
export async function dropWater(id: number): Promise<WaterRow | null | false> {
  const row = (await allWater()).find((r) => r.Id === id)
  if (!row) return null
  if (row.HKUUID) return false
  await deleteRecord(TABLE, id)
  return row
}
export const mlFrom = (b: { oz?: unknown; ml?: unknown }) => mlOf(b.ml !== undefined ? b.ml : Number(b.oz) * ML_PER_OZ)

export async function waterHandler(req: VercelRequest, res: VercelResponse) {
  if (!requireAccess(req, res)) return
  const q = req.query, body = (req.body ?? {}) as Record<string, unknown>
  if (req.method === 'GET' && q.id === undefined) {
    const day = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    let list = await allWater()
    if (day(q.from) && day(q.to)) {
      const r = localDayToUtcRange(q.from, q.to, Number(q.offsetMinutes) || 0), a = Date.parse(r.gte), b = Date.parse(r.lte)
      list = list.filter((w) => Date.parse(w.Date) >= a && Date.parse(w.Date) <= b)
    }
    const read = (await listAllRecords<{ At?: string }>(READ)).list[0]?.At ?? null
    res.status(200).json({ list: list.map(withOz), read })
    return
  }
  if (req.method === 'POST' && q.id === undefined) {
    const ml = mlFrom(body), date = body.date === undefined ? new Date().toISOString() : moment(body.date)
    if (ml === null || !date) { res.status(400).json({ error: 'oz or ml (up to 200 oz) and a moment are needed' }); return }
    const source = req.headers['x-agent-token'] ? 'claude' : typeof body.source === 'string' ? body.source.slice(0, 60) : 'app'
    res.status(201).json({ entry: withOz(await addWater(ml, date, source)) })
    return
  }
  if (req.method === 'PUT' && q.id === 'health') {
    const from = moment(body.from), to = moment(body.to)
    if (!from || !to || !Array.isArray(body.samples)) { res.status(400).json({ error: 'from, to and samples are needed' }); return }
    const want = new Map<string, { date: string; ml: number; source: string }>()
    for (const s of body.samples as Record<string, unknown>[]) {
      const date = moment(s.date), ml = mlOf(s.ml)
      if (typeof s.uuid === 'string' && s.uuid && date && ml !== null && date >= from && date < to) want.set(s.uuid, { date, ml, source: typeof s.source === 'string' ? s.source.slice(0, 60) : 'Apple Health' })
    }
    let added = 0, removed = 0
    for (const r of await allWater()) {
      if (!r.HKUUID) continue
      if (want.delete(r.HKUUID)) continue
      if (r.Date >= from && r.Date < to) { await deleteRecord(TABLE, r.Id); removed++ }
    }
    for (const [uuid, s] of want) { await createRecord(TABLE, { Date: s.date, Ml: s.ml, Source: s.source, HKUUID: uuid }); added++ }
    const at = new Date().toISOString(), had = (await listAllRecords<{ Id: number }>(READ)).list[0]
    if (had) await updateRecord(READ, had.Id, { At: at }); else await createRecord(READ, { At: at })
    res.status(200).json({ added, removed })
    return
  }
  if (req.method === 'DELETE' && q.id !== undefined) {
    const gone = await dropWater(Number(q.id))
    if (gone === null) res.status(404).json({ error: 'not found' })
    else if (gone === false) res.status(409).json({ error: 'That reading is from Apple Health. Delete it there.' })
    else res.status(200).json({ before: withOz(gone) })
    return
  }
  res.status(405).json({ error: 'method not allowed' })
}
