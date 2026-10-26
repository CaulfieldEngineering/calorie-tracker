import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  getAuthHeadersFromRequest,
  listAllRecords,
  tableIds,
} from '../_lib/supabase.js'
import { requireAccess } from '../_lib/access.js'

/**
 * #144 — user-facing changelog endpoint.
 *
 * Projects DevNotes into a friendly "What's new" feed:
 *  - Status === 'fixed' (skip open/wontfix)
 *  - Severity in {high, medium} (skip low — internal cleanup the user
 *    doesn't need to see)
 *  - Type in {bug, feature} (skip 'note' — meta-notes not user-facing)
 *  - CreatedAt within the last 60 days (older changes aren't "news")
 *
 * The list is sorted newest-first. Pages aren't part of the contract
 * — at this filter rate the result fits in one response easily.
 *
 * In-memory cache: 5 minutes. The set rarely changes, and a cold-
 * start refetch is the worst case the user pays for. Per-instance
 * cache is fine — there's only one Joe in production and serverless
 * instance count is typically 1-2.
 */

export const config = { maxDuration: 15 }

interface ChangelogEntryOut {
  id: number
  title: string
  summary: string
  type: 'bug' | 'feature'
  severity: 'high' | 'medium'
  createdAt: string
}

const TTL_MS = 5 * 60 * 1000
const WINDOW_DAYS = 60
type CacheKey = string
const cache = new Map<CacheKey, { at: number; data: ChangelogEntryOut[] }>()

function firstSentence(text: string): string {
  if (!text) return ''
  const trimmed = text.trim()
  if (!trimmed) return ''
  // Heuristic split: first ". " / "! " / "? " — preserves abbreviations
  // (no break on "e.g.") because we require trailing whitespace. Falls
  // back to first 180 chars if no terminal punctuation found.
  const match = trimmed.match(/^[^]*?[.!?](?=\s|$)/)
  const sentence = match ? match[0] : trimmed.slice(0, 180)
  return sentence.trim()
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  try {
    const auth = getAuthHeadersFromRequest(req)
    // Cache key keyed on the auth principal so multi-user mode (one
    // day) doesn't leak. In Joe's single-user setup this resolves to
    // one key. The auth object stringifies to a stable form.
    const cacheKey: CacheKey = JSON.stringify(auth) ?? 'anon'
    const cached = cache.get(cacheKey)
    if (cached && Date.now() - cached.at < TTL_MS) {
      res.setHeader('cache-control', 'private, max-age=300')
      res.setHeader('x-cache', 'hit')
      res.status(200).json({ entries: cached.data })
      return
    }

    const tableId = tableIds.devNotes()
    const cutoffMs = Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000
    const cutoffIso = new Date(cutoffMs).toISOString()

    // Filter Status=fixed + CreatedAt window at the query layer. Severity
    // and Type are filtered in code below — the underlying adapter's
    // multi-enum where syntax varies between NocoDB and Supabase and the
    // result set is small enough that one extra in-process pass is fine.
    const result = await listAllRecords<Record<string, unknown>>(
      tableId,
      {
        where: `(Status,eq,fixed)~and(CreatedAt,gte,${cutoffIso})`,
        sort: '-CreatedAt',
      },
      auth,
    )

    const entries: ChangelogEntryOut[] = []
    for (const row of result.list) {
      const type = row.Type as string | undefined
      const severity = row.Severity as string | undefined
      if (type !== 'bug' && type !== 'feature') continue
      if (severity !== 'high' && severity !== 'medium') continue
      const idRaw = row.Id
      const id =
        typeof idRaw === 'number' ? idRaw : typeof idRaw === 'string' ? Number(idRaw) : NaN
      if (!Number.isFinite(id)) continue
      const title = String(row.Title ?? '').trim() || 'Untitled change'
      const description = typeof row.Description === 'string' ? row.Description : ''
      const createdAt = typeof row.CreatedAt === 'string' ? row.CreatedAt : ''
      if (!createdAt) continue
      entries.push({
        id,
        title,
        summary: firstSentence(description),
        type,
        severity,
        createdAt,
      })
    }

    cache.set(cacheKey, { at: Date.now(), data: entries })
    res.setHeader('cache-control', 'private, max-age=300')
    res.setHeader('x-cache', 'miss')
    res.status(200).json({ entries })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[changelog] failed:', message)
    res.status(500).json({ error: message })
  }
}
