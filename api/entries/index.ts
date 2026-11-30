import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createRecord, getAuthHeadersFromRequest, listAllRecords, listRecords, tableIds } from '../_lib/supabase.js'
import { localDayToUtcRange } from '../_lib/time.js'
import { AGENT_SOURCE, agentAuth, buildAgentCreate, isMissingSourceColumn } from '../_lib/agent.js'
import { requireAccess } from '../_lib/access.js'
import { accessHandler } from '../_lib/access-route.js'
import { weightsHandler } from '../_lib/weights-route.js'
import { settingsHandler } from '../_lib/settings-route.js'

/**
 * Bump from the default 10s (Vercel Hobby) to 30s (#103 follow-up).
 */
export const config = { maxDuration: 30 }

/**
 * Server-side in-memory cache (#106, simplified in #115).
 *
 * Module state on the warm Vercel instance — keyed by from/to
 * range. 30s TTL covers the typical Diary-mount-then-retry
 * pattern without serving truly stale data.
 *
 * Stale-on-error fallback REMOVED (#115): with Supabase as the
 * backend, terminal errors are rare and serving stale data
 * silently is confusing. If the live read fails, the client's
 * own localStorage cache fallback handles it.
 *
 * Per-instance only — different warm Vercel instances have
 * independent caches. Acceptable for a single-user app.
 */
interface CacheEntry {
  payload: { list: unknown[]; pageInfo: unknown }
  cachedAt: number
}
const TTL_MS = 30_000
const cache = new Map<string, CacheEntry>()

function cacheKey(from: string | undefined, to: string | undefined, offsetMinutes: number | null): string {
  // #131b — factor offsetMinutes into the cache key. A stale cache entry
  // from before the local-day refactor (or from a request with a
  // different TZ in a future multi-user world) would otherwise serve
  // the wrong row set.
  return `${from ?? ''}|${to ?? ''}|${offsetMinutes ?? ''}`
}

function parseOffsetMinutes(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  // Reject anything but a signed integer of reasonable magnitude.
  // Earth's TZs span roughly ±14h = ±840 minutes; clamp generously.
  if (!/^-?\d{1,4}$/.test(raw)) return null
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n)) return null
  if (n < -900 || n > 900) return null
  return n
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // /api/access (device pairing) is rewritten here; it does its own auth.
  if (req.query.__route === 'access') return accessHandler(req, res)
  // /api/weights[/:id] (weight log) is rewritten here too; it does its own access check.
  if (req.query.__route === 'weights') return weightsHandler(req, res)
  if (req.query.__route === 'settings') return settingsHandler(req, res)
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  try {
    const tableId = tableIds.foodEntries()
    const auth = getAuthHeadersFromRequest(req)
    // #120 Phase D — only cache when running in service-role mode.
    // Once Phase E ships and requests carry user JWTs, multi-user
    // cross-pollination through a shared cache would be catastrophic
    // (Joe's row served from cache to wife's request). Service-role
    // mode is single-tenant by construction so the cache stays safe.
    const cacheable = auth.apikey === process.env.SUPABASE_SERVICE_ROLE_KEY

    // Claude agent mode (docs/claude-access.md). No x-agent-token header =
    // the app's normal path, unchanged. A wrong token is refused outright.
    const agent = agentAuth(req)
    if (agent === 'bad') {
      res.status(401).json({ error: 'bad agent token' })
      return
    }

    if (req.method === 'GET') {
      const from = typeof req.query.from === 'string' ? req.query.from : undefined
      const to = typeof req.query.to === 'string' ? req.query.to : undefined
      const offsetMinutes = parseOffsetMinutes(req.query.offsetMinutes)
      const key = cacheKey(from, to, offsetMinutes)
      const now = Date.now()

      // Fresh-cache fast path (#106). When a cached response is
      // still within TTL, serve immediately without touching the
      // database. Reduces throttle pressure during burst-load
      // scenarios (Diary range change + immediate refetch).
      // Agents always read live, so a read-back right after a write
      // (possibly on another warm instance) is never served stale.
      if (cacheable && agent !== 'ok') {
        const cached = cache.get(key)
        if (cached && now - cached.cachedAt < TTL_MS) {
          res.status(200).json({
            ...cached.payload,
            cached: true,
            cachedAt: cached.cachedAt,
          })
          return
        }
      }

      // #131b — when the client sends offsetMinutes (the Diary always
      // does now), translate the local-date range into a precise UTC
      // instant range. That makes the filter semantically "rows from
      // the user's local June 12", with no widening-then-post-filter
      // dance and no upper-bound-midnight cutoff bug. When the client
      // doesn't send offsetMinutes (older clients, ad-hoc scripts, the
      // diagnostic curl invocations we ran during the #131 audit), fall
      // back to the legacy exactDate path — parseNocoWhere already
      // expands those boundaries to whole UTC days (#131 a2f359c).
      let where: string | undefined
      if (offsetMinutes != null && from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
        const range = localDayToUtcRange(from, to, offsetMinutes)
        where = `(DateTime,ge,${range.gte})~and(DateTime,le,${range.lte})`
      } else {
        const parts = [
          from ? `(DateTime,ge,exactDate,${from})` : null,
          to ? `(DateTime,le,exactDate,${to})` : null,
        ].filter(Boolean)
        where = parts.length ? parts.join('~and') : undefined
      }

      // Paginate — date ranges can return >100 rows for a busy
      // month/week view.
      const result = await listAllRecords(tableId, {
        where,
        sort: '-DateTime',
      }, auth)
      const payload = { list: result.list, pageInfo: result.pageInfo }
      if (cacheable) cache.set(key, { payload, cachedAt: now })
      res.status(200).json(payload)
      return
    }

    if (req.method === 'POST' && agent === 'ok') {
      const built = buildAgentCreate((req.body ?? {}) as Record<string, unknown>)
      if (built.errors) {
        res.status(400).json({ error: `missing/invalid: ${built.errors.join(', ')}` })
        return
      }
      let sourceMarked = true
      let created: { Id: number }
      try {
        created = await createRecord<{ Id: number }>(tableId, built.fields, auth)
      } catch (err) {
        // FoodEntries.Source arrives via migration 2026-10-26; until it is
        // applied, still log the entry rather than fail (same degrade-
        // gracefully pattern as the ChatHistory token columns, #190).
        if (!isMissingSourceColumn(err)) throw err
        const { Source: _s, ...rest } = built.fields
        void _s
        sourceMarked = false
        created = await createRecord<{ Id: number }>(tableId, rest, auth)
      }
      cache.clear()
      // Read back so the caller sees exactly what the Diary will render.
      const fetched = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${created.Id})`,
        limit: 1,
      }, auth)
      res.status(201).json({
        entry: fetched.list[0] ?? created,
        source: sourceMarked ? AGENT_SOURCE : null,
      })
      return
    }

    if (req.method === 'POST') {
      const body = req.body as Record<string, unknown>
      const created = await createRecord(tableId, body, auth)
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
