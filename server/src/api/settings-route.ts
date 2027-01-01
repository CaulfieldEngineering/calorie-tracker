import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createRecord, deleteRecord, getAuthHeadersFromRequest, listAllRecords, updateRecord } from '../store.ts'
import { requireAccess } from './access.ts'

/**
 * Targets and profile on the server (2026-11-30: calorie/macro targets, height, birth date, sex
 * on the server so Claude can read and set them). Served at /api/settings (vercel.json rewrite into the
 * entries function: the project is at Vercel Hobby's 12-function cap). A device key or the agent token.
 *
 * Stored as ONE row of the existing DevNotes table (Type "app-settings", the JSON in Description), because
 * a new table needs a SQL migration that cannot be run from here; scripts/migrations/2026-11-30-app-settings.sql
 * holds the proper table for when it is. DevNotes listings hide this row (api/devnotes/index.ts).
 *
 * GET /api/settings        -> { settings: {...} | null, updatedAt }
 * PUT /api/settings  {...} -> merges the given fields (validated), returns the stored settings
 * DELETE /api/settings     -> removes the stored row (the next app open sends its local values up again)
 */
export const SETTINGS_TYPE = 'app-settings'

type Settings = {
  dailyKcal?: number | null
  dailyProteinG?: number | null
  energyGoalType?: 'maintenance' | 'deficit' | 'surplus' | 'custom'
  energyGoalKcal?: number | null
  heightCm?: number | null
  birthDate?: string | null
  sex?: 'male' | 'female' | null
  weightLb?: number | null
}

const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined)

function clean(body: Record<string, unknown>): { fields: Settings; errors: string[] } {
  const f: Settings = {}
  const errors: string[] = []
  const take = <K extends keyof Settings>(k: K, v: Settings[K] | undefined, allowNull = false) => {
    if (body[k] === undefined) return
    if (allowNull && body[k] === null) (f as Record<string, unknown>)[k] = null
    else if (v === undefined) errors.push(k)
    else f[k] = v
  }
  take('dailyKcal', num(body.dailyKcal, 500, 10000), true)
  take('dailyProteinG', num(body.dailyProteinG, 0, 600), true)
  take('energyGoalKcal', num(body.energyGoalKcal, -5000, 5000), true)
  take('heightCm', num(body.heightCm, 90, 250), true)
  take('weightLb', num(body.weightLb, 40, 900), true)
  take('energyGoalType', ['maintenance', 'deficit', 'surplus', 'custom'].includes(body.energyGoalType as string) ? (body.energyGoalType as Settings['energyGoalType']) : undefined)
  take('sex', body.sex === 'male' || body.sex === 'female' ? body.sex : undefined, true)
  take('birthDate', typeof body.birthDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.birthDate) ? body.birthDate : undefined, true)
  return { fields: f, errors }
}

type Row = { Id: number; Description?: string | null; UpdatedAt?: string | null; CreatedAt?: string | null }

async function findRow(auth: ReturnType<typeof getAuthHeadersFromRequest>): Promise<Row | undefined> {
  const r = await listAllRecords<Row>('DevNotes', { where: `(Type,eq,${SETTINGS_TYPE})` }, auth)
  return r.list[0]
}

function parse(row?: Row): Settings | null {
  if (!row?.Description) return null
  try {
    return JSON.parse(row.Description) as Settings
  } catch {
    return null
  }
}

/** The stored settings, for the other handlers. */
export const settingsNow = async () => parse(await findRow(getAuthHeadersFromRequest({})))

export async function settingsHandler(req: VercelRequest, res: VercelResponse) {
  if (!requireAccess(req, res)) return
  try {
    const auth = getAuthHeadersFromRequest(req)
    const row = await findRow(auth)
    if (req.method === 'GET') {
      res.status(200).json({ settings: parse(row), updatedAt: row?.UpdatedAt ?? row?.CreatedAt ?? null })
      return
    }
    if (req.method === 'PUT') {
      const { fields, errors } = clean((req.body ?? {}) as Record<string, unknown>)
      if (errors.length) {
        res.status(400).json({ error: `invalid: ${errors.join(', ')}` })
        return
      }
      const merged = { ...(parse(row) ?? {}), ...fields }
      const now = new Date().toISOString()
      if (row) await updateRecord('DevNotes', row.Id, { Description: JSON.stringify(merged), UpdatedAt: now }, auth)
      else await createRecord('DevNotes', { Title: 'App settings (targets and profile)', Description: JSON.stringify(merged), Type: SETTINGS_TYPE, Status: 'internal' }, auth)
      res.status(200).json({ settings: merged, updatedAt: now })
      return
    }
    if (req.method === 'DELETE') {
      if (row) await deleteRecord('DevNotes', row.Id, auth)
      res.status(200).json({ deleted: !!row })
      return
    }
    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
}
