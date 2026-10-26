import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getAuthHeadersFromRequest, listAllRecords, tableIds } from '../_lib/supabase.js'
import { requireAccess } from '../_lib/access.js'

/** 30s budget for retry-laden NocoDB reads (#103 follow-up). */
export const config = { maxDuration: 30 }

/**
 * GET /api/chathistory
 * Returns every chat message row in chronological order, ready to be
 * displayed in the chat panel. Each row corresponds to one message.
 *
 * Uses listAllRecords (paginates) because NocoDB Cloud caps single
 * responses at pageSize=100 (devnote #90 — desktop incognito was
 * stuck on yesterday because we silently truncated to oldest 100).
 *
 * Disables CDN caching explicitly so a stale chathistory response
 * can't be served when the underlying rows changed. The response is
 * device-agnostic but it's also tiny + read-fresh-every-time —
 * cache-control: no-store is cheaper than letting one stale read
 * propagate.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  try {
    const auth = getAuthHeadersFromRequest(req)
    const result = await listAllRecords<Record<string, unknown>>(tableIds.chatHistory(), {
      sort: 'Id',
    }, auth)
    console.log(
      `[chathistory] returned ${result.list.length} rows in ${result.pagesFetched} page(s); totalRows=${result.pageInfo.totalRows}`,
    )
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
    res.status(200).json({ list: result.list })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
