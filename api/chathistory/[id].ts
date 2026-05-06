import type { VercelRequest, VercelResponse } from '@vercel/node'
import { deleteRecord, listRecords, tableIds } from '../_lib/nocodb.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const id = Number(req.query.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: 'invalid id' })
    return
  }

  try {
    const tableId = tableIds.chatHistory()

    if (req.method === 'GET') {
      const result = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      })
      const row = result.list[0]
      if (!row) {
        res.status(404).json({ error: 'not found' })
        return
      }
      let messages: unknown = []
      if (typeof row.Messages === 'string' && row.Messages) {
        try {
          messages = JSON.parse(row.Messages)
        } catch {
          messages = []
        }
      }
      res.status(200).json({ ...row, Messages: messages })
      return
    }

    if (req.method === 'DELETE') {
      await deleteRecord(tableId, id)
      res.status(204).end()
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
