import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createRecord, listAllRecords, tableIds } from '../../_lib/nocodb.js'

/**
 * Bump from the default 10s (Vercel Hobby) to 30s (#103 follow-up).
 * NocoDB's retry layer (up to 8 attempts × exponential backoff) plus
 * pagination for date ranges can easily exceed 10s. Without this, the
 * Hobby tier would kill the function mid-retry, the client would see
 * a dropped connection, and the Diary skeleton state would hang
 * until the client's own 20s timeout fires.
 */
export const config = { maxDuration: 30 }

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

      // Paginate (devnote #90) — date ranges can return >100 rows
      // for a busy month/week view; NocoDB caps single-page at 100.
      const result = await listAllRecords(tableId, {
        where: where || undefined,
        sort: '-DateTime',
      })
      res.status(200).json({ list: result.list, pageInfo: result.pageInfo })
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
