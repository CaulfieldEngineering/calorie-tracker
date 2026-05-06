import type { VercelRequest, VercelResponse } from '@vercel/node'
import { listRecords, tableIds } from '../_lib/nocodb.js'

/**
 * GET /api/chathistory
 * Returns every chat message row in chronological order, ready to be
 * displayed in the chat panel. Each row corresponds to one message.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  try {
    const result = await listRecords<Record<string, unknown>>(tableIds.chatHistory(), {
      sort: 'Id',
      limit: 2000,
    })
    res.status(200).json({ list: result.list })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
