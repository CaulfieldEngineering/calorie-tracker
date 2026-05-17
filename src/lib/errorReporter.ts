import { createDevNote } from './api'

/**
 * Auto-report bugs to NocoDB (devnotes #20 + #79).
 *
 * Two entry points:
 *   1. `installErrorReporter()` — hooks `window.error` and
 *      `window.unhandledrejection` for uncaught failures the user
 *      may or may not have noticed.
 *   2. `reportError(message, context)` — explicit call from
 *      `setError` sites for the red banners in chat / meals / diary
 *      (e.g. OpenRouter 400, NocoDB 429, 413, partial-failure
 *      persistError). Returns the created devnote ID so callers can
 *      surface a muted "(reported automatically · bug #N)" line.
 *
 * Design rules (the reporter must never make things worse):
 *  - Send-and-forget. Any throw inside the reporter is swallowed.
 *  - No recursion: a failed auto-report does NOT auto-report itself.
 *  - Dedupe within a 5-minute rolling window per (signature, route,
 *    build-sha) so a 6×-retried 429 produces one bug, not six.
 *  - Dev-mode gate: in `vite dev`, suppress unless
 *    `localStorage.dev_report=1`. Stops local hot-reload noise.
 */

const DEDUPE_MS = 5 * 60_000
const recent = new Map<string, number>()

function shouldReport(key: string): boolean {
  const now = Date.now()
  const last = recent.get(key)
  if (last && now - last < DEDUPE_MS) return false
  recent.set(key, now)
  // Bound the map. 100 keys handles a long session without bloating.
  if (recent.size > 100) {
    for (const [k, t] of recent) if (now - t > DEDUPE_MS) recent.delete(k)
  }
  return true
}

function isDev(): boolean {
  return import.meta.env?.DEV === true
}

function devReportingEnabled(): boolean {
  try {
    return localStorage.getItem('dev_report') === '1'
  } catch {
    return false
  }
}

/** True when auto-reporting is on (i.e. prod, or dev with the flag). */
function reportingEnabled(): boolean {
  return !isDev() || devReportingEnabled()
}

/**
 * Normalize a free-form error message into a stable dedupe signature
 * (devnote #79). The goal: "chat (500): NocoDB create 429:
 * ThrottlerException: Too Many Requests" should produce the SAME
 * stem on every retry, so the rolling-window dedupe collapses bursts
 * into one bug.
 *
 *  - Lowercase
 *  - Strip request-ids and Vercel trace tokens (look like
 *    `iad1::74vd7-1778199328575-ced0ad8b5920`)
 *  - Collapse digit runs to `#`
 *  - Trim to the first ~80 chars after normalization
 */
export function signatureStem(msg: string): string {
  return msg
    .toLowerCase()
    // Vercel-style trace tokens: "iad1::74vd7-1778199328575-..." — the
    // alphanumeric prefix before `::` plus everything attached to it.
    // Matched first because the suffix would otherwise be partially
    // captured by the hex pass below.
    .replace(/\b[a-z]{2,5}\d*::\S+/gi, '<trace>')
    .replace(/[a-f0-9]{6,}-?[a-f0-9-]+/g, '*') // hex / hash tails
    .replace(/\b\d+\b/g, '#') // digit runs (counts, sizes)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

/**
 * Pick a severity from the error message. HTTP status codes that the
 * user can usually retry around (429 throttler, 413 payload, 400
 * provider quirk) land at medium. Anything else — likely an uncaught
 * JS error or a 5xx pattern we don't recognise — gets high so it
 * surfaces above the noise in triage.
 */
function severityFor(msg: string): 'low' | 'medium' | 'high' {
  if (/\b(429|413|408|425|400|401|403|404)\b/.test(msg)) return 'medium'
  if (/\b(throttler|payload too large|prefill|network error|failed to fetch|load failed)\b/i.test(msg)) {
    return 'medium'
  }
  return 'high'
}

function currentRoute(): string {
  return typeof location !== 'undefined' ? location.pathname : ''
}

function buildSha(): string {
  // Vite-injected at build (vite.config.ts define block).
  try {
    return typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : ''
  } catch {
    return ''
  }
}

interface ReportContext {
  /** Which UI surface raised the error — "chat", "meals", "diary", etc. */
  component?: string
  /** Free-form structured detail; sanitized before persistence. See
   *  `sanitizeDetail` for the rules — image URLs are stripped and text
   *  values clipped so the auto-bug doesn't leak user content. */
  detail?: Record<string, unknown>
}

/**
 * Sanitize a context detail map before it lands in a NocoDB row
 * (devnote #83 batch 3 — security item).
 *
 * Auto-reports run on every red banner, and call sites pass things
 * like `flow`, `stage`, `model`, `attachmentCount`, etc. Most are
 * structured + safe. But a future caller could accidentally pass
 * raw user message content or photo data URLs into the detail —
 * those would persist verbatim into a DevNote, which is internal
 * but still capturing potentially sensitive food/health text.
 *
 * Rules:
 *  - Any string value: strip http(s):// URLs and data:image/...
 *    payloads, then trim to 200 chars. Replacements keep a `[url
 *    redacted]` / `[image redacted]` marker so triage knows
 *    something was there.
 *  - Numbers / booleans / null: passed through unchanged.
 *  - Nested objects / arrays: stringified, sanitized as text, then
 *    re-stringified to 200 chars. Loses structural detail but
 *    guarantees no recursive leakage.
 *  - Reserved keys we always allow at full length (because they're
 *    by definition non-sensitive): `flow`, `stage`, `model`,
 *    `attachmentCount`, `fileCount`, `failureCount`, `entryId`,
 *    `mealId`, `sort`, `from`, `to`, `query`.
 */
const SAFE_KEYS = new Set([
  'flow',
  'stage',
  'model',
  'attachmentCount',
  'fileCount',
  'failureCount',
  'entryId',
  'mealId',
  'sort',
  'from',
  'to',
  'query',
])
const MAX_DETAIL_VALUE_CHARS = 200
const URL_PATTERN = /\bhttps?:\/\/\S+/gi
const DATA_URL_PATTERN = /\bdata:[\w/+.-]+;base64,[A-Za-z0-9+/=]+/gi

function sanitizeStringValue(s: string): string {
  let cleaned = s.replace(DATA_URL_PATTERN, '[image redacted]').replace(URL_PATTERN, '[url redacted]')
  if (cleaned.length > MAX_DETAIL_VALUE_CHARS) {
    cleaned = cleaned.slice(0, MAX_DETAIL_VALUE_CHARS - 1) + '…'
  }
  return cleaned
}

export function sanitizeDetail(detail: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(detail)) {
    if (v == null || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v
      continue
    }
    if (typeof v === 'string') {
      out[k] = SAFE_KEYS.has(k) && v.length <= 500 ? v : sanitizeStringValue(v)
      continue
    }
    // Nested object / array — stringify, sanitize, re-trim. We do
    // NOT recursively walk because the sanitization is a security
    // backstop, not a tool for deeply-nested data preservation. If
    // a call site really needs to attach structured data, flatten
    // it before passing.
    let s: string
    try {
      s = JSON.stringify(v)
    } catch {
      s = '[unserializable]'
    }
    out[k] = sanitizeStringValue(s)
  }
  return out
}

/**
 * File an auto-report for a user-visible error. Returns the new
 * devnote ID on success, or null when:
 *  - reporting is gated off (dev without dev_report=1)
 *  - the signature was already reported in the dedupe window
 *  - the create call failed (network, NocoDB schema, etc.)
 *
 * Callers can surface the returned id in their UI but must NOT
 * predicate any non-cosmetic behaviour on it — null is the common
 * graceful-degradation path.
 */
export async function reportError(
  message: string,
  context: ReportContext = {},
): Promise<number | null> {
  if (!reportingEnabled()) return null
  if (!message) return null

  const stem = signatureStem(message)
  const route = currentRoute()
  const sha = buildSha()
  const key = `auto|${stem}|${route}|${sha}`
  if (!shouldReport(key)) return null

  // Sanitize the user-facing message too — most are clean
  // (HTTP status + provider text) but a stack trace or a wrapped
  // upload error could carry a data URL.
  const safeMessage = sanitizeStringValue(message)
  const title = `Auto: ${context.component ? `${context.component} — ` : ''}${safeMessage}`.slice(0, 200)
  const detailLines: string[] = [
    `Auto-reported from setError in the UI.`,
    ``,
    `Message: ${safeMessage}`,
    route ? `Route: ${route}` : '',
    context.component ? `Component: ${context.component}` : '',
    sha ? `Build: ${sha}` : '',
  ]
  if (context.detail) {
    const sanitized = sanitizeDetail(context.detail)
    detailLines.push('', 'Context:')
    for (const [k, v] of Object.entries(sanitized)) {
      detailLines.push(`  ${k}: ${formatDetail(v)}`)
    }
  }
  const description = detailLines.filter(Boolean).join('\n').slice(0, 4000)

  try {
    const note = await createDevNote({
      title,
      description,
      type: 'bug',
      severity: severityFor(message),
      page: route || undefined,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      source: 'auto',
    })
    return typeof note?.Id === 'number' ? note.Id : null
  } catch (err) {
    // Reporter contract: never raise. The user already sees the
    // original error; we just couldn't file the ticket.
    //
    // Loud log though (#81). The previous silent-swallow hid a
    // months-long auto-report outage caused by the Source single-
    // select column not having "auto" in its options. A console.error
    // with this stable prefix surfaces in browser devtools AND in
    // Vercel function logs, so the next time auto-reporting
    // regresses we see it the next page reload — not weeks later
    // when Joe screenshots a still-untriaged error.
    console.error(
      '[auto-report] createDevNote failed; auto-bug NOT filed:',
      err instanceof Error ? err.message : err,
      { originalError: message, route, sha },
    )
    return null
  }
}

function formatDetail(v: unknown): string {
  if (v == null) return 'null'
  if (typeof v === 'string') return v.length > 200 ? v.slice(0, 200) + '…' : v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  try {
    const s = JSON.stringify(v)
    return s.length > 200 ? s.slice(0, 200) + '…' : s
  } catch {
    return String(v)
  }
}

async function report(title: string, description: string, severity: 'low' | 'medium' | 'high') {
  try {
    await createDevNote({
      title: title.slice(0, 200),
      description: description.slice(0, 4000),
      type: 'bug',
      severity,
      page: typeof location !== 'undefined' ? location.pathname : undefined,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      source: 'auto',
    })
  } catch {
    // see reportError above
  }
}

export function installErrorReporter(): () => void {
  if (!reportingEnabled()) {
    return () => {}
  }

  const onError = (event: ErrorEvent) => {
    const msg = event.message ?? String(event.error ?? 'unknown error')
    const stem = signatureStem(msg)
    const key = `uncaught|${stem}|${event.filename ?? ''}`
    if (!shouldReport(key)) return
    const stack = event.error instanceof Error ? event.error.stack ?? '' : ''
    const description = [
      `Auto-reported uncaught error.`,
      ``,
      `Message: ${msg}`,
      event.filename ? `Source: ${event.filename}:${event.lineno}:${event.colno}` : '',
      buildSha() ? `Build: ${buildSha()}` : '',
      stack ? `Stack:\n${stack}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    void report(`Auto: ${msg}`, description, 'high')
  }

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason
    const msg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : JSON.stringify(reason)?.slice(0, 200) ?? 'unhandled promise rejection'
    const stem = signatureStem(msg)
    const key = `rejection|${stem}`
    if (!shouldReport(key)) return
    const stack = reason instanceof Error ? reason.stack ?? '' : ''
    const description = [
      `Auto-reported unhandled promise rejection.`,
      ``,
      `Reason: ${msg}`,
      buildSha() ? `Build: ${buildSha()}` : '',
      stack ? `Stack:\n${stack}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    void report(`Auto: ${msg}`, description, 'high')
  }

  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)

  return () => {
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
  }
}
