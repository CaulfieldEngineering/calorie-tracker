import type { VercelRequest, VercelResponse } from '@vercel/node'
import { listRecords, tableIds } from '../_lib/nocodb.js'

/**
 * GET /api/chathistory
 * Returns a lightweight list of conversations (without the full Messages payload).
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  try {
    const limit = Number(req.query.limit) || 50
    const result = await listRecords<Record<string, unknown>>(tableIds.chatHistory(), {
      sort: '-LastMessageAt',
      limit,
    })
    // Strip the heavy Messages JSON from the list view.
    const list = result.list.map((r) => {
      const { Messages: _Messages, ...rest } = r
      void _Messages
      return rest
    })
    res.status(200).json({ list })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
