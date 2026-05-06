import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createRecord, listRecords, tableIds } from '../../_lib/nocodb.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const tableId = tableIds.foodEntries()

    if (req.method === 'GET') {
      const from = typeof req.query.from === 'string' ? req.query.from : undefined
      const to = typeof req.query.to === 'string' ? req.query.to : undefined
      const where = [
        from ? `(DateTime,ge,exactDate,${from})` : null,
        to ? `(DateTime,le,exactDate,${to})` : null,
      ].filter(Boolean).join('~and')

      const result = await listRecords(tableId, {
        where: where || undefined,
        sort: '-DateTime',
        limit: 200,
      })
      res.status(200).json(result)
      return
    }

    if (req.method === 'POST') {
      const body = req.body as Record<string, unknown>
      const created = await createRecord(tableId, body)
      res.status(201).json(created)
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
