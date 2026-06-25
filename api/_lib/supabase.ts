/**
 * Supabase adapter (devnote #112).
 *
 * Mirrors the EXACT public surface of api/_lib/nocodb.ts so the
 * rest of the codebase can swap underlying DB engines by changing
 * import paths only. Exports:
 *   - listRecords / listAllRecords
 *   - createRecord / updateRecord / deleteRecord
 *   - uploadDataUrl
 *   - tableIds
 *   - NocoAttachmentMeta (re-exported)
 *   - getServerCircuitState (re-exported)
 *
 * Differences vs NocoDB hidden behind the adapter:
 *   - tableIds returns table NAMES (Supabase uses names, not UUIDs)
 *   - listRecords's `where` accepts the same NocoDB grammar
 *     ((Col,op,Val)~and(...)); a translator emits PostgREST query
 *     params so consumers don't change.
 *   - sort same shape: "-Col,Col2" → "Col.desc,Col2.asc"
 *   - uploadDataUrl writes to Supabase Storage bucket "attachments";
 *     returned NocoAttachmentMeta carries `path` (Supabase) instead
 *     of `id` (NocoDB) but the consumer fields (signedUrl, url,
 *     mimetype, size) are populated identically.
 *   - Post-fetch attachment refresh: each row read iterates known
 *     attachment columns and creates fresh signed URLs. NocoDB did
 *     this server-side; with Supabase we do it client-side after
 *     each read.
 *
 * Rate limiter + server circuit breaker patterns preserved from
 * nocodb.ts as defense-in-depth, but the limiter ceiling is raised
 * from 4 → 50 req/s because Supabase doesn't have the 5 req/s cap
 * that drove the original tight ceiling.
 */

function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} not configured`)
  return v
}

function base(): string {
  return env('SUPABASE_URL').replace(/\/$/, '')
}

/* ─── Dual-mode auth (devnote #120 Phase D) ─────────────────────────── */

/**
 * PostgREST auth header pair. The two-header pattern matches the Supabase
 * client convention:
 *  - `apikey`        — project key (anon for user-scoped requests,
 *                      service_role for the legacy bypass path)
 *  - `authorization` — `Bearer <jwt>` (user's JWT in user-scoped mode,
 *                      same as apikey in service-role mode)
 */
export interface SupaAuth {
  apikey: string
  authorization: string
}

function serviceRoleAuth(): SupaAuth {
  const key = env('SUPABASE_SERVICE_ROLE_KEY')
  return { apikey: key, authorization: `Bearer ${key}` }
}

/**
 * Pick the right auth-header pair for a Vercel request.
 *
 *  - JWT in `Authorization: Bearer ...` AND `SUPABASE_ANON_KEY` is set
 *    → user-scoped mode. PostgREST validates the JWT, sets auth.uid(),
 *      RLS filters / WITH-CHECK fires.
 *  - Otherwise → service-role mode. RLS bypassed; INSERTs without
 *    explicit user_id fall through to the COALESCE(auth.uid(), Joe)
 *    DEFAULT and stamp Joe (Phase D SQL migration).
 *
 * Until Phase E ships the login UI, every live request hits the
 * service-role branch. The user-scoped branch is wired and ready;
 * SUPABASE_ANON_KEY just needs to be added to env to activate it.
 *
 * Logs the chosen mode once per warm Vercel instance so we can see
 * the eventual rollout in function logs without spamming on every
 * request.
 */
const _modeLogged = new Set<string>()
function logModeOnce(mode: 'jwt' | 'service-role' | 'service-role-fallback') {
  if (_modeLogged.has(mode)) return
  _modeLogged.add(mode)
  console.log(`[supabase] mode=${mode}`)
}

interface RequestLike {
  headers?: Record<string, string | string[] | undefined>
}

export function getAuthHeadersFromRequest(req: RequestLike): SupaAuth {
  const raw = req.headers?.authorization ?? req.headers?.Authorization
  const header = Array.isArray(raw) ? raw[0] : raw
  if (typeof header === 'string' && /^Bearer\s+\S+/i.test(header)) {
    const anon = process.env.SUPABASE_ANON_KEY
    if (anon) {
      logModeOnce('jwt')
      return { apikey: anon, authorization: header }
    }
    // JWT was sent but the project anon key isn't configured. Fall
    // back to service-role so the request still succeeds, but warn
    // loudly — once Phase E ships, this means Joe set the auth
    // header on the client but forgot to set SUPABASE_ANON_KEY in
    // Vercel's env. Without the anon key PostgREST rejects the
    // request before RLS even runs.
    logModeOnce('service-role-fallback')
    return serviceRoleAuth()
  }
  logModeOnce('service-role')
  return serviceRoleAuth()
}

// ─── Server-side circuit breaker (preserved from nocodb.ts) ──────────
class SupaCircuitOpenError extends Error {
  readonly name = 'SupaCircuitOpenError'
}
const SERVER_FAIL_THRESHOLD = 3
const SERVER_MIN_OPEN_MS = 60_000
let serverConsecutive429s = 0
let serverOpenUntil = 0
function checkServerCircuit(): void {
  if (Date.now() < serverOpenUntil) {
    throw new SupaCircuitOpenError(
      `Supabase circuit open until ${new Date(serverOpenUntil).toISOString()}`,
    )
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
export function getServerCircuitState(): { open: boolean; openUntil: number } {
  if (Date.now() < serverOpenUntil) return { open: true, openUntil: serverOpenUntil }
  return { open: false, openUntil: 0 }
}

// ─── Retry ladder (preserved, 3 attempts) ─────────────────────────────
const TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504])
const MAX_ATTEMPTS = 3
const BASE_DELAY_MS = 500
function backoffDelay(attempt: number): number {
  const base = BASE_DELAY_MS * Math.pow(2, attempt - 1)
  const jitter = base * 0.5 * (Math.random() - 0.5) * 2
  return Math.max(50, Math.round(base + jitter))
}
function parseRetryAfter(res: Response): number {
  const header = res.headers.get('Retry-After')
  if (!header) return 0
  const seconds = parseInt(header, 10)
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.min(seconds * 1000, 30_000)
}

// ─── Rate limiter (preserved shape, raised again #113) ──────────────
// Supabase free tier handles 500+ rps. We keep the limiter as
// defense-in-depth against runaway loops but raise the ceiling
// generously: at 100 rps a stuck loop is bounded but normal usage
// never touches the limiter.
const RL_LIMIT = 100
const RL_WINDOW_MS = 1000
const rlTimestamps: number[] = []
let rlChain: Promise<void> = Promise.resolve()
async function acquireRateLimit(label: string): Promise<void> {
  const prev = rlChain
  let release!: () => void
  rlChain = new Promise<void>((r) => {
    release = r
  })
  try {
    await prev.catch(() => undefined)
    const now = Date.now()
    while (rlTimestamps.length > 0 && rlTimestamps[0] <= now - RL_WINDOW_MS) {
      rlTimestamps.shift()
    }
    if (rlTimestamps.length < RL_LIMIT) {
      rlTimestamps.push(now)
      return
    }
    const waitMs = Math.max(0, rlTimestamps[0] + RL_WINDOW_MS - now)
    if (waitMs > 0) {
      console.log(`[supa] rate-limit wait: label=${label} waiting ${waitMs}ms`)
      await new Promise((r) => setTimeout(r, waitMs))
    }
    const t = Date.now()
    while (rlTimestamps.length > 0 && rlTimestamps[0] <= t - RL_WINDOW_MS) {
      rlTimestamps.shift()
    }
    rlTimestamps.push(t)
  } finally {
    release()
  }
}

// ─── Core fetch helper (parallel to nocoFetch) ────────────────────────
async function supaFetch(url: string, init: RequestInit): Promise<Response> {
  checkServerCircuit()
  const label = init.method ?? 'GET'
  let lastErr: unknown
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    await acquireRateLimit(label)
    try {
      const res = await fetch(url, init)
      if (!res.ok && TRANSIENT.has(res.status) && attempt < MAX_ATTEMPTS) {
        const retryAfter = parseRetryAfter(res)
        const delay = Math.max(backoffDelay(attempt), retryAfter)
        await new Promise((r) => setTimeout(r, delay))
        continue
      }
      if (!res.ok && res.status === 429) {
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
  throw lastErr instanceof Error ? lastErr : new Error('supaFetch: exhausted retries')
}

// ─── NocoDB-style where translator ────────────────────────────────────
//
// Input: NocoDB grammar
//   `(Col,op,Val)`           → simple
//   `(Col,op,subop,Val)`     → with sub-operator (e.g., exactDate)
//   joined by `~and` / `~or` (we only use ~and in practice)
//
// Output: PostgREST query-param object, e.g.
//   { Title: 'eq.Banana', DateTime: 'gte.2026-05-21' }
//
// Multiple params on the same column overwrite each other in the
// URLSearchParams default. We handle range-on-same-column (ge AND le
// on DateTime) by joining values; for our usage all multi-param
// queries are on DIFFERENT columns so URLSearchParams works as-is.

const OP_MAP: Record<string, string> = {
  eq: 'eq',
  neq: 'neq',
  not: 'neq',
  gt: 'gt',
  ge: 'gte',
  lt: 'lt',
  le: 'lte',
  like: 'like',
  ilike: 'ilike',
  null: 'is',
  notnull: 'not.is',
}

interface WhereClause {
  col: string
  op: string
  val: string
}

export function parseNocoWhere(where: string): WhereClause[] {
  if (!where) return []
  const clauses: WhereClause[] = []
  // Split by ~and (we don't use ~or). Each part is `(Col,op,...,Val)`.
  for (const raw of where.split('~and')) {
    const m = raw.trim().match(/^\((.+)\)$/)
    if (!m) continue
    const inner = m[1]
    // Split on commas but tolerate commas in the value — we know the
    // op slot is always 2nd-position and the sub-op (when present)
    // is `exactDate`. So count: 3 or 4 commas.
    const parts = inner.split(',')
    if (parts.length < 3) continue
    const col = parts[0].trim()
    const op = parts[1].trim()
    // If the third part is "exactDate", value is parts[3..]
    let val: string
    let isExactDate = false
    if (parts[2].trim() === 'exactDate' && parts.length >= 4) {
      val = parts.slice(3).join(',').trim()
      isExactDate = true
    } else {
      val = parts.slice(2).join(',').trim()
    }
    const pgOp = OP_MAP[op] ?? 'eq'
    // #131 — `exactDate` is NocoDB shorthand for "match this calendar
    // day", but PostgREST treats a bare "YYYY-MM-DD" as midnight UTC.
    // That meant `le,exactDate,2026-06-13` actually filtered to
    // `DateTime <= 2026-06-13T00:00:00Z`, dropping every entry logged
    // in the 24h AFTER midnight on the upper-bound day. Joe hit this
    // on the pot-roast (logged 2026-06-13T00:57Z, EDT 20:57 June 12)
    // — server filtered it out of Diary's UTC `to=2026-06-13` window
    // before the client's local-date post-filter could rescue it.
    // Expand the boundary by op direction so the calendar-day intent
    // becomes a real timestamp range.
    if (isExactDate && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
      val = expandExactDateBoundary(pgOp, val)
    }
    clauses.push({ col, op: pgOp, val })
  }
  return clauses
}

/**
 * Expand a NocoDB `exactDate` (YYYY-MM-DD) into the appropriate ISO
 * timestamp for the chosen comparison op (#131). The intent in
 * NocoDB grammar is "this calendar day"; we convert to the matching
 * timestamp boundary so PostgREST compares against the full day.
 *
 *   ge / gte → start of day → `YYYY-MM-DDT00:00:00+00:00`
 *   le / lte → end of day   → `YYYY-MM-DDT23:59:59.999+00:00`
 *   gt       → end of day   (strictly after this day → next day onward)
 *   lt       → start of day (strictly before this day → previous day backward)
 *   eq / neq → start of day (legacy: NocoDB's eq+exactDate compared
 *              just the date part; PostgREST has no equivalent so we
 *              keep the literal midnight value — eq+exactDate isn't
 *              used in practice today but documented here for the
 *              "if you ever wire it up" case).
 *
 * Storing dates in UTC means the calendar day is implicitly the UTC
 * day. That's consistent with how the Diary fetch widens its window
 * by ±1 day on the client (`fetchBounds` in src/pages/Diary.tsx) to
 * cover UTC-vs-local edge cases.
 */
export function expandExactDateBoundary(pgOp: string, date: string): string {
  switch (pgOp) {
    case 'gte':
    case 'lt':
      return `${date}T00:00:00+00:00`
    case 'lte':
    case 'gt':
      return `${date}T23:59:59.999+00:00`
    default:
      return `${date}T00:00:00+00:00`
  }
}

/**
 * Sanitize user-supplied text before interpolating it into a NocoDB-grammar
 * `like` filter value (devnote #146). The grammar's metacharacters —
 * `(` `)` `,` `~` — are structural: a raw query string containing them can
 * terminate the clause early and inject extra conditions into the where
 * translator above. The grammar has no escape syntax, so instead of
 * backslash-escaping we replace each metacharacter with `%` (the like
 * wildcard). That keeps legit searches working — "chicken (grilled)"
 * becomes `chicken %grilled%`, which still matches the original text —
 * while making clause injection impossible. Runs of `%` collapse to one.
 */
export function escapeLikeValue(value: string): string {
  return value.replace(/[(),~]/g, '%').replace(/%{2,}/g, '%')
}

export function translateSort(noco: string): string {
  if (!noco) return ''
  return noco
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('-') ? `${s.slice(1)}.desc` : `${s}.asc`))
    .join(',')
}

// ─── Attachment columns per table ─────────────────────────────────────
// After every read we walk these columns and rehydrate signedUrls.
const ATTACHMENT_COLUMNS: Record<string, string[]> = {
  FoodEntries: ['Photos'],
  ChatHistory: ['Attachments'],
  DevNotes: ['Attachment'],
  // Meals MUST rehydrate too — signed URLs expire after 2h, so a meal photo
  // baked at save time renders broken on any later read unless re-signed here
  // (photo-regression fix: Meals was omitted, so meal photos 403'd after 2h).
  Meals: ['Photos'],
}

const ATTACHMENTS_BUCKET = 'attachments'
const SIGNED_URL_TTL = 7200 // 2h — matches NocoDB's signed URL lifetime closely

async function refreshAttachments(
  rows: unknown[],
  table: string,
  authHeaders: SupaAuth = serviceRoleAuth(),
): Promise<void> {
  const cols = ATTACHMENT_COLUMNS[table]
  if (!cols || cols.length === 0 || rows.length === 0) return
  const allPaths: string[] = []
  const refs: Array<{ att: NocoAttachmentMeta }> = []
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue
    const row = r as Record<string, unknown>
    for (const col of cols) {
      let val = row[col]
      if (typeof val === 'string' && val) {
        try {
          val = JSON.parse(val)
          row[col] = val
        } catch {
          continue
        }
      }
      // Single-attachment columns store an object; multi-attachment
      // columns (NocoDB convention) store an array. Normalise to array.
      let list: NocoAttachmentMeta[] | null = null
      if (Array.isArray(val)) list = val as NocoAttachmentMeta[]
      else if (val && typeof val === 'object') list = [val as NocoAttachmentMeta]
      if (!list) continue
      for (const att of list) {
        if (att && att.path) {
          allPaths.push(att.path)
          refs.push({ att })
        }
      }
    }
  }
  if (allPaths.length === 0) return

  try {
    const res = await supaFetch(
      `${base()}/storage/v1/object/sign/${ATTACHMENTS_BUCKET}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders },
        body: JSON.stringify({ paths: allPaths, expiresIn: SIGNED_URL_TTL }),
      },
    )
    if (!res.ok) {
      console.warn(`[supabase] batch sign failed: ${res.status} ${(await res.text()).slice(0, 200)}`)
      return
    }
    const signed = (await res.json()) as Array<{ path?: string; signedURL?: string; error?: string | null }>
    // Match the response to attachments BY PATH, not by array index. The
    // batch /sign endpoint is not contractually ordered, can omit failed
    // paths, and collapses duplicate paths — positional assignment would
    // mis-pair signed URLs across attachments or skip some, rendering the
    // wrong/broken image (photo-regression robustness fix).
    const signedByPath = new Map<string, string>()
    for (const s of signed) {
      if (s?.path && s.signedURL) signedByPath.set(s.path, s.signedURL)
    }
    for (const { att } of refs) {
      const path = typeof att.path === 'string' ? att.path : undefined
      const signedURL = path ? signedByPath.get(path) : undefined
      if (signedURL) att.signedUrl = `${base()}/storage/v1${signedURL}`
    }
  } catch (err) {
    console.warn('[supabase] attachment sign failed:', err instanceof Error ? err.message : err)
  }
}

// ─── PUBLIC API (parallel to nocodb.ts exports) ───────────────────────

export interface NocoListParams {
  where?: string
  sort?: string
  limit?: number
  offset?: number
}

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

function buildListUrl(table: string, params: NocoListParams): string {
  const q = new URLSearchParams()
  q.set('select', '*')
  if (params.sort) {
    const s = translateSort(params.sort)
    if (s) q.set('order', s)
  }
  if (params.limit) q.set('limit', String(params.limit))
  if (params.offset) q.set('offset', String(params.offset))
  if (params.where) {
    for (const c of parseNocoWhere(params.where)) {
      // Same-column conflicts (e.g. DateTime ge AND le) work in
      // PostgREST by stacking multiple `Col=op.val&Col=op.val` —
      // URLSearchParams.append preserves both.
      q.append(c.col, `${c.op}.${c.val}`)
    }
  }
  return `${base()}/rest/v1/${encodeURIComponent(table)}?${q.toString()}`
}

export async function listRecords<T = unknown>(
  table: string,
  params: NocoListParams = {},
  authHeaders: SupaAuth = serviceRoleAuth(),
): Promise<{
  list: T[]
  pageInfo: {
    totalRows: number
    page: number
    pageSize: number
    isFirstPage: boolean
    isLastPage: boolean
  }
}> {
  const url = buildListUrl(table, params)
  const res = await supaFetch(url, {
    headers: {
      ...authHeaders,
      prefer: 'count=exact', // populate Content-Range with the total
    },
  })
  if (!res.ok) {
    throw new Error(`Supabase list ${res.status}: ${(await res.text()).slice(0, 500)}`)
  }
  const rows = (await res.json()) as T[]
  // Parse Content-Range: "0-9/34"
  const range = res.headers.get('content-range') ?? '*/0'
  const totalMatch = range.match(/\/(\d+|\*)$/)
  const totalRows = totalMatch && totalMatch[1] !== '*' ? parseInt(totalMatch[1], 10) : rows.length
  const limit = params.limit ?? rows.length
  const offset = params.offset ?? 0
  const page = limit > 0 ? Math.floor(offset / limit) + 1 : 1
  await refreshAttachments(rows as unknown[], table, authHeaders)
  return {
    list: rows,
    pageInfo: {
      totalRows,
      page,
      pageSize: limit,
      isFirstPage: offset === 0,
      isLastPage: offset + rows.length >= totalRows,
    },
  }
}

const MAX_PAGES = 50

export async function listAllRecords<T = unknown>(
  table: string,
  params: Omit<NocoListParams, 'offset'> = {},
  authHeaders: SupaAuth = serviceRoleAuth(),
): Promise<{
  list: T[]
  pageInfo: {
    totalRows: number
    page: number
    pageSize: number
    isFirstPage: boolean
    isLastPage: boolean
  }
  pagesFetched: number
}> {
  const aggregated: T[] = []
  let offset = 0
  let lastPageInfo:
    | { totalRows: number; page: number; pageSize: number; isFirstPage: boolean; isLastPage: boolean }
    | undefined
  let pagesFetched = 0
  // PostgREST can serve large pages but 1000 is the conservative max;
  // matching NocoDB's 100 keeps response sizes predictable and lets
  // the rate limiter pace big tables.
  const perPageLimit = 1000

  while (pagesFetched < MAX_PAGES) {
    const page = await listRecords<T>(table, {
      ...params,
      limit: perPageLimit,
      offset,
    }, authHeaders)
    aggregated.push(...page.list)
    lastPageInfo = page.pageInfo
    pagesFetched++
    if (page.pageInfo.isLastPage) break
    offset += page.list.length || perPageLimit
    if (page.list.length === 0) break
  }

  if (pagesFetched >= MAX_PAGES && lastPageInfo && !lastPageInfo.isLastPage) {
    console.warn(
      `[listAllRecords] hit MAX_PAGES=${MAX_PAGES} for ${table}; truncating.`,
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
  table: string,
  record: Record<string, unknown>,
  authHeaders: SupaAuth = serviceRoleAuth(),
): Promise<T> {
  const url = `${base()}/rest/v1/${encodeURIComponent(table)}`
  const res = await supaFetch(url, {
    method: 'POST',
    headers: {
      ...authHeaders,
      'content-type': 'application/json',
      prefer: 'return=representation',
    },
    body: JSON.stringify(record),
  })
  if (!res.ok) {
    throw new Error(`Supabase create ${res.status}: ${(await res.text()).slice(0, 500)}`)
  }
  const rows = (await res.json()) as T[]
  // PostgREST returns an array even for single inserts. The legacy
  // NocoDB API returned a bare object on create. Unwrap so consumer
  // code keeps working unchanged.
  await refreshAttachments(rows as unknown[], table, authHeaders)
  return Array.isArray(rows) ? (rows[0] as T) : (rows as T)
}

export async function updateRecord<T = unknown>(
  table: string,
  id: number,
  patch: Record<string, unknown>,
  authHeaders: SupaAuth = serviceRoleAuth(),
): Promise<T> {
  // PostgREST PATCH with the row filter in the URL. Strip any Id from
  // the patch body to avoid conflicts.
  const { Id: _stripId, ...body } = patch as Record<string, unknown>
  void _stripId
  const url = `${base()}/rest/v1/${encodeURIComponent(table)}?Id=eq.${id}`
  const res = await supaFetch(url, {
    method: 'PATCH',
    headers: {
      ...authHeaders,
      'content-type': 'application/json',
      prefer: 'return=representation',
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    throw new Error(`Supabase update ${res.status}: ${(await res.text()).slice(0, 500)}`)
  }
  const rows = (await res.json()) as T[]
  await refreshAttachments(rows as unknown[], table, authHeaders)
  return Array.isArray(rows) ? (rows[0] as T) : (rows as T)
}

export async function deleteRecord(
  table: string,
  id: number,
  authHeaders: SupaAuth = serviceRoleAuth(),
): Promise<void> {
  const url = `${base()}/rest/v1/${encodeURIComponent(table)}?Id=eq.${id}`
  const res = await supaFetch(url, {
    method: 'DELETE',
    headers: authHeaders,
  })
  if (!res.ok) {
    throw new Error(`Supabase delete ${res.status}: ${(await res.text()).slice(0, 500)}`)
  }
}

export const tableIds = {
  // Supabase uses table NAMES, not UUIDs. Same accessor shape so the
  // caller doesn't change.
  foodEntries: () => 'FoodEntries',
  chatHistory: () => 'ChatHistory',
  devNotes: () => 'DevNotes',
  meals: () => 'Meals',
}

/**
 * Upload a data URL to Supabase Storage. Returns NocoAttachmentMeta
 * with `path` + `signedUrl` populated; consumer code reads
 * `signedUrl ?? url` so this drop-in replaces the NocoDB version.
 */
export async function uploadDataUrl(
  dataUrl: string,
  storagePath = 'chat-attachments',
  authHeaders: SupaAuth = serviceRoleAuth(),
): Promise<NocoAttachmentMeta> {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) throw new Error('not a data URL')
  const [, mimetype, base64] = match
  const buffer = Buffer.from(base64, 'base64')
  const ext = mimetype.split('/')[1]?.split('+')[0] || 'bin'
  const filename = `${storagePath}/chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`

  const uploadUrl = `${base()}/storage/v1/object/${ATTACHMENTS_BUCKET}/${filename}`
  const res = await supaFetch(uploadUrl, {
    method: 'POST',
    headers: {
      ...authHeaders,
      'content-type': mimetype,
      'cache-control': 'max-age=3600',
    },
    body: buffer,
  })
  if (!res.ok) {
    throw new Error(`Supabase upload ${res.status}: ${(await res.text()).slice(0, 500)}`)
  }

  // Generate a fresh signed URL so the caller can use it immediately.
  const signRes = await supaFetch(
    `${base()}/storage/v1/object/sign/${ATTACHMENTS_BUCKET}/${filename}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders },
      body: JSON.stringify({ expiresIn: SIGNED_URL_TTL }),
    },
  )
  let signedUrl: string | undefined
  if (signRes.ok) {
    const j = (await signRes.json()) as { signedURL?: string }
    if (j.signedURL) signedUrl = `${base()}/storage/v1${j.signedURL}`
  }

  return {
    path: filename,
    title: filename.split('/').pop() ?? filename,
    mimetype,
    size: buffer.byteLength,
    signedUrl,
  }
}
