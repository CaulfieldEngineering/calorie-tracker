import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createRecord, listAllRecords, tableIds } from '../../_lib/supabase.js'

/**
 * Bump from the default 10s (Vercel Hobby) to 30s (#103 follow-up).
 */
export const config = { maxDuration: 30 }

/**
 * Server-side in-memory cache (devnote #106). Module state on the
 * warm Vercel instance — keyed by from/to range. TTL keeps the
 * cache hot for typical poll-back-quickly scenarios (Diary mount
 * + manual retry) without serving truly stale data.
 *
 * When NocoDB throws (throttle, network), we serve the cached
 * result instead of bubbling the error to the client. The
 * response includes a `cached: true` flag + cachedAt so the
 * client knows what it's looking at.
 *
 * Per-instance only — different warm instances have independent
 * caches. That's fine for a single-user app; cross-instance
 * coherence isn't worth the complexity.
 */
interface CacheEntry {
  payload: { list: unknown[]; pageInfo: unknown }
  cachedAt: number
}
const TTL_MS = 30_000
const cache = new Map<string, CacheEntry>()

function cacheKey(from: string | undefined, to: string | undefined): string {
  return `${from ?? ''}|${to ?? ''}`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const tableId = tableIds.foodEntries()

    if (req.method === 'GET') {
      const from = typeof req.query.from === 'string' ? req.query.from : undefined
      const to = typeof req.query.to === 'string' ? req.query.to : undefined
      const key = cacheKey(from, to)
      const now = Date.now()

      // Fresh-cache fast path (#106). When a cached response is
      // still within TTL, serve immediately without touching
      // NocoDB. Reduces throttle pressure during burst-load
      // scenarios (Diary range change + immediate refetch).
      const cached = cache.get(key)
      if (cached && now - cached.cachedAt < TTL_MS) {
        res.status(200).json({
          ...cached.payload,
          cached: true,
          cachedAt: cached.cachedAt,
        })
        return
      }

      const where = [
        from ? `(DateTime,ge,exactDate,${from})` : null,
        to ? `(DateTime,le,exactDate,${to})` : null,
      ].filter(Boolean).join('~and')

      try {
        // Paginate (devnote #90) — date ranges can return >100 rows
        // for a busy month/week view; NocoDB caps single-page at 100.
        const result = await listAllRecords(tableId, {
          where: where || undefined,
          sort: '-DateTime',
        })
        const payload = { list: result.list, pageInfo: result.pageInfo }
        cache.set(key, { payload, cachedAt: now })
        res.status(200).json(payload)
        return
      } catch (err) {
        // #106 — NocoDB unavailable. Serve last-known cache for
        // THIS range if we have one, even if past TTL. Better
        // than a 500.
        if (cached) {
          console.warn(
            `[entries] NocoDB failed; serving stale cache (age ${Math.round((now - cached.cachedAt) / 1000)}s):`,
            err instanceof Error ? err.message : err,
          )
          res.status(200).json({
            ...cached.payload,
            cached: true,
            cachedAt: cached.cachedAt,
            stale: true,
          })
          return
        }
        throw err
      }
    }

    if (req.method === 'POST') {
      const body = req.body as Record<string, unknown>
      const created = await createRecord(tableId, body)
      // Invalidate the cache — a POST changed the underlying data.
      cache.clear()
      res.status(201).json(created)
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Friendly throttle remap (#99 → applied here too).
    const friendly = /429|throttler|too many requests/i.test(message)
      ? 'Hit a rate limit — please try again in a moment.'
      : message
    res.status(500).json({ error: friendly })
  }
}
