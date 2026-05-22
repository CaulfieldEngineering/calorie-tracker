function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} not configured`)
  return v
}

function base() {
  return env('NOCODB_BASE_URL').replace(/\/$/, '')
}

function headers() {
  return {
    'xc-token': env('NOCODB_API_TOKEN'),
    'content-type': 'application/json',
  }
}

/**
 * fetch wrapper with retry-and-backoff for transient NocoDB failures.
 *
 * NocoDB Cloud's free-tier ThrottlerException (429) is the dominant flake
 * mode in normal use — bursts of dashboard navigation easily clear the
 * per-second limit, and the previous single 200ms retry was almost
 * useless against it (devnote #64). Cold starts and the original "Load
 * failed" symptom (#25) are still covered.
 *
 * Strategy: up to MAX_ATTEMPTS, exponential backoff with jitter. Sleep
 * grows ~500ms → ~1.0s → ~2.0s with ±25% jitter so concurrent retriers
 * don't synchronise.
 */
/**
 * Server-side circuit breaker (devnote #102).
 *
 * Mirrors the client breaker in src/lib/circuit-breaker.ts. The
 * client breaker stops the BROWSER from hammering NocoDB; this
 * one stops the SERVER (Vercel function) from doing the same. AI
 * tool calls in a multi-tool turn fire several NocoDB requests
 * sequentially through the write semaphore — without this, if
 * NocoDB is throttled, each tool call burns 60s of retry ladder
 * before failing, the whole 60s function budget gets used up on
 * one tool, and the user-facing turn times out completely.
 *
 * With the breaker open, subsequent NocoDB calls inside the same
 * function invocation throw immediately with a labelled error
 * that classifyThrown() in tools.ts maps to error_type='throttled'.
 * The AI then sees the structured error on its next iteration and
 * follows the #102 policy: stop retrying, tell the user.
 *
 * Per-instance state. Resets on cold start (Vercel) or every
 * warm-instance request that hits a non-throttled response.
 */
class NocoCircuitOpenError extends Error {
  readonly name = 'NocoCircuitOpenError'
}
const SERVER_FAIL_THRESHOLD = 3
const SERVER_MIN_OPEN_MS = 60_000 // 1 minute — much shorter than the client's 5min because the function lifetime is bounded
let serverConsecutive429s = 0
let serverOpenUntil = 0
function checkServerCircuit(): void {
  if (Date.now() < serverOpenUntil) {
    throw new NocoCircuitOpenError(`NocoDB circuit open until ${new Date(serverOpenUntil).toISOString()}`)
  }
}
function noteServerFailure(status: number, retryAfterMs = 0): void {
  if (status !== 429) return
  serverConsecutive429s++
  if (serverConsecutive429s >= SERVER_FAIL_THRESHOLD) {
    const until = Date.now() + Math.max(SERVER_MIN_OPEN_MS, retryAfterMs)
    if (until > serverOpenUntil) serverOpenUntil = until
  }
}
function noteServerSuccess(): void {
  if (serverConsecutive429s > 0 || serverOpenUntil > 0) {
    serverConsecutive429s = 0
    serverOpenUntil = 0
  }
}

/**
 * Public read of the server breaker state — used by api/chat.ts to
 * compose the INFRA STATUS line at the top of the system prompt
 * (#102). When the breaker is open the AI is told ahead-of-time
 * that NocoDB writes will fail; it then avoids attempting them and
 * tells the user instead.
 */
export function getServerCircuitState(): { open: boolean; openUntil: number } {
  if (Date.now() < serverOpenUntil) return { open: true, openUntil: serverOpenUntil }
  return { open: false, openUntil: 0 }
}

const NOCODB_TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504])
// #109 Phase 1.3 — DROPPED 8 → 3.
//
// The #107 audit found that NocoDB Cloud free is 5 req/s. An
// 8-attempt retry ladder × 5 req/s means a single 429 chews
// through ~8 bucket slots over ~30 s of backoff, GUARANTEEING
// further 429s on the same instance. The retry layer was
// amplifying the very problem it was meant to absorb.
//
// 3 attempts is enough for transient blips (network jitter,
// cold-start TCP) but not so many that we make sustained
// throttle worse. The client circuit breaker (#101) opens after
// the 3rd consecutive failure and pauses requests entirely —
// that's the right response to a hot throttle, not "keep
// retrying".
//
// Worst-case sleep ladder (with ±25% jitter):
//   attempt 1 retry: 500ms
//   attempt 2 retry: 1s
// Total worst-case ~1.5s — single user-perceived hiccup, no
// retry-storm contribution.
const MAX_ATTEMPTS = 3
const BASE_DELAY_MS = 500

function backoffDelay(attempt: number): number {
  // attempt is 1-based for the FIRST retry. Jitter is ±25% of the base.
  const base = BASE_DELAY_MS * Math.pow(2, attempt - 1)
  const jitter = base * 0.5 * (Math.random() - 0.5) * 2 // ±25%
  return Math.max(50, Math.round(base + jitter))
}

/**
 * Process-level write semaphore (devnote #99).
 *
 * NocoDB Cloud's throttler counts requests per second, per IP. The AI
 * chat round-trip routinely fires 4-8 writes in quick succession
 * (assistant tool_calls row, tool result rows, food entries) and the
 * old per-request retry-and-backoff layer alone couldn't keep that
 * burst under the limit — multiple parallel writes from one warm
 * Vercel instance overran the bucket, then retried in lockstep when
 * the throttler said 429, repeating the burst.
 *
 * The semaphore serialises ALL writes (POST/PATCH/DELETE/upload)
 * through a module-level promise chain with a small pacing gap
 * between them. Reads stay concurrent — they're cheap and not what
 * blows the rate limit. Per-instance only; cross-instance bursts
 * (rare for a single-user app) are still possible but unlikely.
 *
 * The wider the gap, the safer the throttler. ~150ms is wide enough
 * for the throttler to recover but narrow enough that a 4-write
 * chain finishes in under a second of pacing overhead.
 */
const WRITE_GAP_MS = 150
let writeChain: Promise<void> = Promise.resolve()

/**
 * Hard rate-limiter for ALL NocoDB requests (devnote #110).
 *
 * NocoDB Cloud free tier caps at 5 req/s per IP. The #107 audit
 * found this by inspecting response headers. Joe's decision: stay
 * on the free tier and rate-limit our own traffic.
 *
 * This limiter sits in front of every nocoFetch call (reads AND
 * writes — the write semaphore above only paces writes; reads
 * could still burst). Sliding-window algorithm: track timestamps
 * of the last N requests; if N are already inside the 1s window,
 * sleep until the oldest exits.
 *
 * Limit = 4 (not 5) on purpose — leaves 1 rps headroom for
 * latency jitter and concurrent-instance bursts. A single Vercel
 * function instance staying at 4 req/s plus another cold-start
 * instance briefly issuing a request keeps the bucket from
 * tripping at 5.
 *
 * Acquisitions are serialised through a promise chain so
 * concurrent callers can't all pass the "window has room" check
 * simultaneously. The first 4 requests in a fresh window each
 * await the chain (cheap microtask) and pass immediately; the
 * 5th waits ~250ms for the first to exit the window.
 *
 * Telemetry: only log when a caller actually waits (waitMs > 0),
 * so a normal idle burst stays quiet.
 */
const RL_LIMIT = 4
const RL_WINDOW_MS = 1000
const rlTimestamps: number[] = []
let rlChain: Promise<void> = Promise.resolve()
// Snapshot of queued waiters at acquisition time, used only for
// the [noco] log line so we can see how deep the queue gets in
// production traces.
let rlPendingDepth = 0

async function acquireRateLimit(label: string): Promise<void> {
  rlPendingDepth++
  const queuedAt = rlPendingDepth
  const prev = rlChain
  let release!: () => void
  rlChain = new Promise<void>((r) => {
    release = r
  })
  try {
    await prev.catch(() => {
      /* predecessor's error is its own problem */
    })
    const now = Date.now()
    // Drop expired timestamps off the front of the window.
    while (rlTimestamps.length > 0 && rlTimestamps[0] <= now - RL_WINDOW_MS) {
      rlTimestamps.shift()
    }
    if (rlTimestamps.length < RL_LIMIT) {
      rlTimestamps.push(now)
      return
    }
    // Window full — sleep until the oldest entry exits.
    const waitMs = Math.max(0, rlTimestamps[0] + RL_WINDOW_MS - now)
    if (waitMs > 0) {
      console.log(
        `[noco] rate-limit wait: label=${label} queued at ${queuedAt} items, waiting ${waitMs}ms`,
      )
      await new Promise((r) => setTimeout(r, waitMs))
    }
    // Re-drop any timestamps that aged out while we slept, then push.
    const t = Date.now()
    while (rlTimestamps.length > 0 && rlTimestamps[0] <= t - RL_WINDOW_MS) {
      rlTimestamps.shift()
    }
    rlTimestamps.push(t)
  } finally {
    rlPendingDepth--
    release()
  }
}

/**
 * Test-only hook: reset rate-limiter state between vitest runs.
 * NOT used in production code paths.
 */
export function __resetRateLimitForTests(): void {
  rlTimestamps.length = 0
  rlChain = Promise.resolve()
  rlPendingDepth = 0
}

/** Test-only hook for the smoke test. */
export function __acquireRateLimitForTests(label: string): Promise<void> {
  return acquireRateLimit(label)
}

function serialiseWrite<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeChain
  let release!: () => void
  writeChain = new Promise<void>((r) => {
    release = r
  })
  return (async () => {
    await prev.catch(() => {
      /* swallow predecessor errors — they're already surfaced to that caller */
    })
    try {
      return await fn()
    } finally {
      setTimeout(release, WRITE_GAP_MS)
    }
  })()
}

/**
 * Parse a Retry-After header (devnote #99). NocoDB Cloud sometimes
 * includes this on 429s. Spec allows seconds OR an HTTP-date; we
 * support seconds and treat anything else as 0 (fall back to our own
 * backoff ladder). Returns milliseconds, capped at 30s to avoid a
 * server tarpitting us indefinitely.
 */
function parseRetryAfter(res: Response): number {
  const header = res.headers.get('Retry-After')
  if (!header) return 0
  const seconds = parseInt(header, 10)
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 30_000)
  return 0
}

async function nocoFetch(url: string, init: RequestInit): Promise<Response> {
  // Fast-fail when the server-side circuit is open (#102). The AI's
  // next iteration sees the throttled error_type and tells the user
  // instead of burning the function's 60s budget on retry storms.
  checkServerCircuit()
  // Hard rate-limit gate (#110). Every NocoDB request waits for a
  // token before issuing. Limit is 4 req/s sustained / 4 burst,
  // leaving 1 rps headroom under NocoDB Cloud free's 5 rps cap.
  // Acquired BEFORE the retry loop so each retry separately
  // re-acquires (a retry IS another NocoDB hit).
  const labelForRL = init.method ?? 'GET'
  let lastErr: unknown
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    await acquireRateLimit(labelForRL)
    try {
      const res = await fetch(url, init)
      if (!res.ok && NOCODB_TRANSIENT.has(res.status) && attempt < MAX_ATTEMPTS) {
        // #99: honour Retry-After when present, else fall back to
        // our own exponential ladder. Whichever is longer wins —
        // the server's hint is authoritative but our floor protects
        // against a header of 0 or "now please".
        const retryAfter = parseRetryAfter(res)
        const delay = Math.max(backoffDelay(attempt), retryAfter)
        await new Promise((r) => setTimeout(r, delay))
        continue
      }
      if (!res.ok && res.status === 429) {
        // Terminal 429 (out of retries) — arm the breaker so the
        // remaining tool calls in this turn fast-fail and the AI
        // gets to respond instead of timing out (#102).
        noteServerFailure(res.status, parseRetryAfter(res))
      } else if (res.ok) {
        noteServerSuccess()
      }
      return res
    } catch (err) {
      lastErr = err
      if (attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, backoffDelay(attempt)))
        continue
      }
      throw err
    }
  }
  // Loop always returns or throws above — this is a TS-narrowing tail.
  throw lastErr instanceof Error ? lastErr : new Error('nocoFetch: exhausted retries')
}

export interface NocoListParams {
  where?: string
  sort?: string
  limit?: number
  offset?: number
}

export async function listRecords<T = unknown>(
  tableId: string,
  params: NocoListParams = {},
): Promise<{
  list: T[]
  pageInfo: { totalRows: number; page: number; pageSize: number; isFirstPage: boolean; isLastPage: boolean }
}> {
  const search = new URLSearchParams()
  if (params.where) search.set('where', params.where)
  if (params.sort) search.set('sort', params.sort)
  if (params.limit) search.set('limit', String(params.limit))
  if (params.offset) search.set('offset', String(params.offset))
  const url = `${base()}/api/v2/tables/${tableId}/records?${search}`
  const res = await nocoFetch(url, { headers: headers() })
  if (!res.ok) throw new Error(`NocoDB list ${res.status}: ${await res.text()}`)
  return res.json() as ReturnType<typeof listRecords<T>>
}

/**
 * Paginated full read (devnote #90). NocoDB Cloud silently caps
 * single-request responses at pageSize=100 regardless of the
 * `limit` query param. listRecords with limit:2000 returns just
 * the first 100 with `isLastPage:false` — callers that need EVERY
 * row (chat history, conversation context for the LLM) silently
 * truncate.
 *
 * listAllRecords loops `offset += pageSize` until `isLastPage` is
 * true, concatenating each page. Safety cap at MAX_PAGES so a
 * runaway table can't tie up the function indefinitely.
 *
 * Returns the same shape as listRecords but with `list` containing
 * all rows and `pageInfo` from the final page.
 */
const MAX_PAGES = 50 // 50 × 100 = 5,000 rows hard cap — plenty for our tables

export async function listAllRecords<T = unknown>(
  tableId: string,
  params: Omit<NocoListParams, 'offset'> = {},
): Promise<{
  list: T[]
  pageInfo: { totalRows: number; page: number; pageSize: number; isFirstPage: boolean; isLastPage: boolean }
  pagesFetched: number
}> {
  const aggregated: T[] = []
  let offset = 0
  let lastPageInfo:
    | { totalRows: number; page: number; pageSize: number; isFirstPage: boolean; isLastPage: boolean }
    | undefined
  let pagesFetched = 0

  // Always request the max single-page size NocoDB will give. If
  // the caller passed a tighter limit they probably wanted a single
  // page — they should use listRecords. listAllRecords is for
  // get-everything.
  const perPageLimit = 100

  while (pagesFetched < MAX_PAGES) {
    const page = await listRecords<T>(tableId, {
      ...params,
      limit: perPageLimit,
      offset,
    })
    aggregated.push(...page.list)
    lastPageInfo = page.pageInfo
    pagesFetched++
    if (page.pageInfo.isLastPage) break
    offset += page.list.length || perPageLimit
    // Defensive — if NocoDB returned an empty page without
    // isLastPage=true, break to avoid an infinite loop.
    if (page.list.length === 0) break
  }

  if (pagesFetched >= MAX_PAGES && lastPageInfo && !lastPageInfo.isLastPage) {
    console.warn(
      `[listAllRecords] hit MAX_PAGES=${MAX_PAGES} for table ${tableId} (totalRows=${lastPageInfo.totalRows}); truncating.`,
    )
  }

  return {
    list: aggregated,
    pageInfo:
      lastPageInfo ?? {
        totalRows: 0,
        page: 0,
        pageSize: 0,
        isFirstPage: true,
        isLastPage: true,
      },
    pagesFetched,
  }
}

export async function createRecord<T = unknown>(
  tableId: string,
  record: Record<string, unknown>,
): Promise<T> {
  // Serialised through the module-level write chain (#99) so
  // burst-writes within a single chat turn can't overrun the
  // NocoDB Cloud throttler. nocoFetch still retries on 429 if one
  // sneaks through.
  return serialiseWrite(async () => {
    const url = `${base()}/api/v2/tables/${tableId}/records`
    const res = await nocoFetch(url, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(record),
    })
    if (!res.ok) throw new Error(`NocoDB create ${res.status}: ${await res.text()}`)
    return (await res.json()) as T
  })
}

export async function updateRecord<T = unknown>(
  tableId: string,
  id: number,
  patch: Record<string, unknown>,
): Promise<T> {
  return serialiseWrite(async () => {
    const url = `${base()}/api/v2/tables/${tableId}/records`
    const res = await nocoFetch(url, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ Id: id, ...patch }),
    })
    if (!res.ok) throw new Error(`NocoDB update ${res.status}: ${await res.text()}`)
    return (await res.json()) as T
  })
}

export async function deleteRecord(tableId: string, id: number): Promise<void> {
  await serialiseWrite(async () => {
    const url = `${base()}/api/v2/tables/${tableId}/records`
    const res = await nocoFetch(url, {
      method: 'DELETE',
      headers: headers(),
      body: JSON.stringify({ Id: id }),
    })
    if (!res.ok) throw new Error(`NocoDB delete ${res.status}: ${await res.text()}`)
  })
}

export const tableIds = {
  foodEntries: () => env('NOCODB_TABLEID_FOODENTRIES'),
  chatHistory: () => env('NOCODB_TABLEID_CHATHISTORY'),
  devNotes: () => env('NOCODB_TABLEID_DEVNOTES'),
  meals: () => env('NOCODB_TABLEID_MEALS'),
}

/** NocoDB attachment metadata — exactly what comes back from the upload endpoint
 *  and what the Attachment column expects on write. The NocoDB read response
 *  also fills in fresh `signedUrl` (and `thumbnails.*`) on every fetch. */
export interface NocoAttachmentMeta {
  url?: string
  signedUrl?: string
  title?: string
  mimetype?: string
  size?: number
  width?: number
  height?: number
  id?: string
  thumbnails?: Record<string, { signedUrl?: string; url?: string }>
  path?: string
}

/**
 * Upload a data URL to NocoDB storage and return the attachment metadata.
 * Store the metadata in an Attachment column on a row so NocoDB regenerates
 * a fresh `signedUrl` on every read (the unsigned `url` field is private S3
 * and returns 403 on direct GET).
 */
export async function uploadDataUrl(
  dataUrl: string,
  storagePath = 'chat-attachments',
): Promise<NocoAttachmentMeta> {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) throw new Error('not a data URL')
  const [, mimetype, base64] = match
  const buffer = Buffer.from(base64, 'base64')
  const ext = mimetype.split('/')[1]?.split('+')[0] || 'bin'
  const filename = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`

  // Serialised (#99). Image uploads run through the same gate as
  // record writes so a multi-image attach doesn't burst the
  // throttler.
  return serialiseWrite(async () => {
    const form = new FormData()
    form.append('file', new Blob([buffer], { type: mimetype }), filename)

    const url = `${base()}/api/v2/storage/upload?path=${encodeURIComponent(storagePath)}`
    const res = await nocoFetch(url, {
      method: 'POST',
      headers: { 'xc-token': env('NOCODB_API_TOKEN') },
      body: form,
    })
    if (!res.ok) {
      throw new Error(`NocoDB upload ${res.status}: ${await res.text()}`)
    }
    const json = (await res.json()) as NocoAttachmentMeta[]
    const first = Array.isArray(json) ? json[0] : (json as unknown as NocoAttachmentMeta)
    if (!first) throw new Error('NocoDB upload returned no result')
    return first
  })
}
