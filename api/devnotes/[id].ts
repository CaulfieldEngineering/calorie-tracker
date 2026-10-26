import type { VercelRequest, VercelResponse } from '@vercel/node'
import { deleteRecord, getAuthHeadersFromRequest, tableIds, updateRecord } from '../_lib/supabase.js'
import { requireAccess } from '../_lib/access.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  const id = Number(req.query.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: 'invalid id' })
    return
  }

  try {
    const tableId = tableIds.devNotes()
    const auth = getAuthHeadersFromRequest(req)

    if (req.method === 'PATCH') {
      const body = req.body as Record<string, unknown>
      const updated = await updateRecord(tableId, id, body, auth)
      res.status(200).json(updated)
      return
    }

    if (req.method === 'DELETE') {
      await deleteRecord(tableId, id, auth)
      res.status(204).end()
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
