import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createRecord, deleteRecord, getAuthHeadersFromRequest, listAllRecords, updateRecord } from './supabase.js'
import { localDayToUtcRange } from './time.js'
import { requireAccess } from './access.js'

/**
 * Weight log (2026-11-30, Joe: "We need a way for you to check my weight. The app should have it too").
 * Served at /api/weights and /api/weights/:id through vercel.json rewrites into the entries function
 * (/api/entries?__route=weights), because the project is at Vercel Hobby's 12-function cap.
 * Same access as every other route: a device key or the agent token.
 *
 * Table "WeightSamples" (Id, Date, Weight_kg, Source, HKUUID). The API speaks pounds (the app's unit)
 * and kilograms; rows are stored in kg.
 *
 * GET    /api/weights?from=YYYY-MM-DD&to=YYYY-MM-DD&offsetMinutes=N   newest first, each with `lbs`
 * POST   /api/weights   { date (YYYY-MM-DD or ISO with offset), lbs | kg, source?, uuid? }
 *                       or { samples: [{ uuid, date, kg, source? }] } (Apple Health upload, idempotent by uuid)
 * PATCH  /api/weights/:id   { lbs | kg, date?, source? }
 * DELETE /api/weights/:id
 */
const TABLE = 'WeightSamples'
const KG_PER_LB = 0.45359237

type Row = { Id: number; Date: string; Weight_kg: number; Source?: string | null; HKUUID?: string | null }

const withLbs = (r: Row) => ({ ...r, lbs: Math.round((Number(r.Weight_kg) / KG_PER_LB) * 10) / 10 })

function kgFrom(body: Record<string, unknown>): number | null {
  const kg = Number(body.kg)
  const lbs = Number(body.lbs)
  if (body.kg !== undefined && Number.isFinite(kg) && kg > 20 && kg < 400) return Math.round(kg * 1000) / 1000
  if (body.lbs !== undefined && Number.isFinite(lbs) && lbs > 40 && lbs < 900) return Math.round(lbs * KG_PER_LB * 1000) / 1000
  return null
}

function isoDate(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  // A bare day means local midday, so the day it was logged for never shifts.
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T12:00:00.000Z`
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null
  const t = Date.parse(s)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

export async function weightsHandler(req: VercelRequest, res: VercelResponse) {
  if (!requireAccess(req, res)) return
  try {
    const auth = getAuthHeadersFromRequest(req)
    const id = req.query.id !== undefined ? Number(req.query.id) : undefined
    if (id !== undefined && !Number.isFinite(id)) {
      res.status(400).json({ error: 'invalid id' })
      return
    }

    if (req.method === 'GET') {
      const from = typeof req.query.from === 'string' ? req.query.from : undefined
      const to = typeof req.query.to === 'string' ? req.query.to : undefined
      const off = typeof req.query.offsetMinutes === 'string' && /^-?\d{1,4}$/.test(req.query.offsetMinutes) ? parseInt(req.query.offsetMinutes, 10) : 0
      let where: string | undefined
      if (id !== undefined) where = `(Id,eq,${id})`
      else if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
        const r = localDayToUtcRange(from, to, off)
        where = `(Date,ge,${r.gte})~and(Date,le,${r.lte})`
      }
      const result = await listAllRecords<Row>(TABLE, { where, sort: '-Date' }, auth)
      res.status(200).json({ list: result.list.map(withLbs) })
      return
    }

    if (req.method === 'POST') {
      const body = (req.body ?? {}) as Record<string, unknown>
      if (Array.isArray(body.samples)) {
        const have = new Set(
          (await listAllRecords<Row>(TABLE, {}, auth)).list.map((r) => r.HKUUID).filter((u): u is string => !!u),
        )
        let added = 0
        for (const s of body.samples as Array<Record<string, unknown>>) {
          const uuid = typeof s.uuid === 'string' ? s.uuid : ''
          const date = isoDate(s.date)
          const kg = kgFrom({ kg: s.kg })
          if (!uuid || !date || kg === null || have.has(uuid)) continue
          await createRecord(TABLE, { Date: date, Weight_kg: kg, Source: typeof s.source === 'string' ? s.source : 'Apple Health', HKUUID: uuid }, auth)
          have.add(uuid)
          added++
        }
        res.status(200).json({ added })
        return
      }
      const date = isoDate(body.date) ?? new Date().toISOString()
      const kg = kgFrom(body)
      if (kg === null) {
        res.status(400).json({ error: 'lbs (40-900) or kg (20-400) required' })
        return
      }
      const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim().slice(0, 120) : 'app'
      const created = await createRecord<Row>(TABLE, { Date: date, Weight_kg: kg, Source: source, HKUUID: typeof body.uuid === 'string' ? body.uuid : null }, auth)
      res.status(201).json({ entry: withLbs(created) })
      return
    }

    if (id === undefined) {
      res.status(400).json({ error: 'id required' })
      return
    }

    if (req.method === 'PATCH') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const patch: Record<string, unknown> = {}
      if (body.lbs !== undefined || body.kg !== undefined) {
        const kg = kgFrom(body)
        if (kg === null) {
          res.status(400).json({ error: 'invalid weight' })
          return
        }
        patch.Weight_kg = kg
      }
      if (body.date !== undefined) {
        const d = isoDate(body.date)
        if (!d) {
          res.status(400).json({ error: 'invalid date' })
          return
        }
        patch.Date = d
      }
      if (typeof body.source === 'string') patch.Source = body.source.slice(0, 120)
      if (!Object.keys(patch).length) {
        res.status(400).json({ error: 'nothing to update' })
        return
      }
      const updated = await updateRecord<Row>(TABLE, id, patch, auth)
      res.status(200).json({ entry: withLbs(updated) })
      return
    }

    if (req.method === 'DELETE') {
      await deleteRecord(TABLE, id, auth)
      res.status(200).json({ deleted: id })
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
}
