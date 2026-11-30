import type {
  ChangelogEntry,
  ChatHistoryRow,
  ChatMessage,
  DevNote,
  FoodEntry,
  Meal,
  NocoAttachmentMeta,
} from './types'
import {
  CircuitOpenError,
  getCircuitState,
  noteFailure as noteCircuitFailure,
  noteSuccess as noteCircuitSuccess,
} from './circuit-breaker'
import { getAccessToken } from './supabase-client'
import { ensureEnrolled, getDeviceKey, noteUnauthorized } from './device-auth'

/**
 * Attach Authorization: Bearer <jwt> to outgoing requests when
 * a session is live (#120 Phase E). Headers may be undefined, a
 * Headers instance, a string-pair array, or a plain object — we
 * normalise to a plain object since that's what every call site
 * in this file passes in today.
 *
 * Returns the original headers untouched when there's no JWT
 * (unconfigured project OR signed out), which preserves the
 * service-role fallback path documented in getAuthHeadersFromRequest
 * on the server side (Phase D).
 */
async function withAuthHeader(headers: HeadersInit | undefined): Promise<HeadersInit | undefined> {
  const token = await getAccessToken()
  // 2026-10-26 lockdown — every /api call carries this device's key
  // (src/lib/device-auth.ts, api/_lib/access.ts).
  if (!getDeviceKey()) await ensureEnrolled()
  const deviceKey = getDeviceKey()
  if (!token && !deviceKey) return headers
  const merged: Record<string, string> = {}
  if (headers) {
    if (headers instanceof Headers) headers.forEach((v, k) => (merged[k] = v))
    else if (Array.isArray(headers)) for (const [k, v] of headers) merged[k] = v
    else Object.assign(merged, headers)
  }
  if (token) merged.Authorization = `Bearer ${token}`
  if (deviceKey) merged['x-device-key'] = deviceKey
  return merged
}

export interface ChatRequestMessage {
  role: ChatMessage['role']
  content: ChatMessage['content']
  tool_call_id?: string
  tool_calls?: ChatMessage['tool_calls']
}

export interface ChatRequest {
  /** The new user message being sent this turn. Server fetches the rest of the
   *  history from the database. */
  message: ChatRequestMessage
  model?: string
  clientNow?: string
  /**
   * Pre-formatted [USER ACTION CONTEXT] block describing things the user
   * did directly in the app UI between the previous assistant message
   * and this send (currently: manual diary deletions — devnote #62).
   * Server injects it into the system prompt for THIS turn only and does
   * not persist it. Client clears its local queue on success. Empty
   * string / undefined skips injection.
   */
  userActionContext?: string
  /**
   * NocoDB attachment metadata for images that were uploaded SEPARATELY
   * via /api/upload-images before this chat call (devnote #67). When
   * present, the server uses these to populate the ChatHistory row's
   * Attachments column directly — `message.content` carries hosted URLs
   * (no `data:` URLs) so the chat-call payload stays small. Order
   * matches the order images appear in the user message's content
   * parts. Empty / undefined → server falls back to its legacy
   * data-URL-upload path inside persistMessage (still works, just
   * subject to Vercel's ~4.5 MB function-payload limit).
   */
  userMessageAttachments?: NocoAttachmentMeta[]
  /**
   * Marks this request as the synthetic "Continue." auto-fire from
   * the client's continuation chain (#128 → #134). The server uses
   * this to:
   *   - skip persisting the user message to ChatHistory (so the
   *     "Continue." bubble doesn't appear in the chat thread)
   *   - skip the persistError fallback paths for the user message
   * The AI STILL sees the message in conversation context — it's
   * appended to fullMessages just before the OpenRouter call, just
   * not written to the DB. The manual Continue button (the post-
   * ceiling fallback) does NOT set this flag — that one IS a user
   * action and should be persisted normally.
   */
  continuation?: boolean
}

export interface ChatResponse {
  newMessages: ChatRequestMessage[]
  /** When the server replaced inline data URLs with NocoDB-hosted URLs,
   *  the rewritten user message comes back here so the client can swap. */
  userMessage?: ChatRequestMessage
  /** Set when one or more inserts to the ChatHistory table failed. */
  persistError?: string
  /** Set when the model call itself failed. The user's message was still
   *  saved (server persists user input first), so the chat is preserved. */
  modelError?: string
  /**
   * #203 — non-user-facing raw error behind a masked `modelError`
   * ("the AI service returned an unexpected response" / the multimodal
   * "send one photo at a time" hint). NOT shown to the user; the
   * client forwards it into the auto-bug report's detail so triage
   * sees what actually broke instead of the sanitized line.
   */
  modelErrorDiagnostic?: string
  /**
   * perf/model-routing — the OpenRouter model the server autonomously
   * routed this turn to, its tier, and the `function` it performed. NOT
   * user-facing (no model picker / disclaimer). Used by the dev HUD
   * (`?debug=1`), the upcoming cost tracker, and the auto-bug diagnostic.
   */
  modelUsed?: string
  modelTier?: 'tier1_chat' | 'tier2_vision' | 'tier3_agentic'
  chatFunction?: 'chat' | 'photo_analysis' | 'agentic'
  /**
   * #206 — set when the turn ended without a real assistant reply (the
   * model returned empty after a tool call, even after a retry). The
   * "turn didn't finish cleanly" fallback bubble is shown to the user;
   * this carries the non-user-facing reason for the bug log so the
   * failure mode is diagnosable.
   */
  turnIncompleteReason?: string
  /**
   * Set when the server's soft-watchdog (#134) fired AND we want the
   * client to render a "Continue" affordance instead of the red error
   * banner (#127). modelError is intentionally absent in this case —
   * the trailing assistant message already carries a friendly summary
   * of what got done; the client just needs to attach a continuation
   * flag to that last bubble and stay quiet otherwise.
   */
  partialContinuation?: {
    /** How many user-facing tool actions actually landed before the
     *  watchdog cut us off. 0 means "nothing to brag about", which the
     *  client uses to decide whether to soft-report the timeout to the
     *  auto-bug reporter as a distinct signal. */
    completedToolCount: number
    /** Short prose summary of what got done — already baked into the
     *  trailing assistant message; surfaced again here so non-render
     *  callers (analytics, logs) can read it without re-walking the
     *  message list. */
    completedSummary: string
  }
}

/**
 * fetch wrapper with retry-and-backoff for transient failures.
 *
 * Why retry: bug #25 ("Load failed" after many messages) is the Safari/iOS
 * generic message for any aborted fetch — most often a Vercel cold start, a
 * dropped connection during keyboard transitions, or a NocoDB hiccup.
 *
 * Why exponential backoff (devnote #64): NocoDB Cloud's free-tier 429
 * (ThrottlerException) was only being retried once at 250ms — almost
 * useless against bursty navigation that lights up the rate limiter. We
 * now do up to 4 attempts (idempotent verbs only) with ~500ms / ~1s /
 * ~2s ± 25% jitter so concurrent retriers don't synchronise.
 *
 * Non-idempotent verbs (POST/PATCH/DELETE) still get a single attempt —
 * we don't want to double-create / double-update on a flaky 429. The
 * server-side mirror in api/_lib/nocodb.ts handles those retries
 * internally where it's safe (each call is a single NocoDB op).
 *
 * Errors are normalized to a stable "label (status): detail" shape so the UI
 * can render meaningful copy instead of the bare TypeError.
 */
const TRANSIENT_STATUS = new Set([0, 408, 425, 429, 500, 502, 503, 504])
// #109 Phase 1.3 — dropped 4 → 2 for the same reason the server-side
// MAX_ATTEMPTS dropped 8 → 3. Client × server retry ladders compound:
// the client's 4 attempts each kick the server's 8 attempts → up to
// 32 NocoDB hits per "request" on the old setup. With both ladders
// trimmed (2 × 3 = 6) AND the breaker tripping fast after 3
// consecutive failures (#101), the storm contribution from retries
// becomes bounded.
const MAX_IDEMPOTENT_ATTEMPTS = 2
const BASE_DELAY_MS = 500

function isTransientStatus(status: number): boolean {
  return TRANSIENT_STATUS.has(status)
}

function isIdempotent(method: string | undefined): boolean {
  if (!method) return true
  const m = method.toUpperCase()
  return m === 'GET' || m === 'HEAD'
}

function backoffDelay(attempt: number): number {
  const base = BASE_DELAY_MS * Math.pow(2, attempt - 1)
  const jitter = base * 0.5 * (Math.random() - 0.5) * 2 // ±25%
  return Math.max(50, Math.round(base + jitter))
}

/**
 * Per-call timeout (devnote #100). Without this, a Vercel function
 * that times out (Hobby = 10s ceiling) or a network drop mid-fetch
 * could leave the client `fetch` promise pending indefinitely —
 * `pending`/loading state never resolves, UI looks hung. The hard
 * ceiling here guarantees every request settles within a bounded
 * window even if the server is dead silent.
 *
 * 65s for chat covers the server's maxDuration=60 plus a small grace.
 * 20s for lists / writes is generous for NocoDB Cloud + the #99
 * write semaphore pacing but still bounded.
 */
const DEFAULT_TIMEOUT_MS = 20_000
const CHAT_TIMEOUT_MS = 65_000

function timeoutFor(label: string): number {
  return label === 'chat' ? CHAT_TIMEOUT_MS : DEFAULT_TIMEOUT_MS
}

/**
 * Parse a Retry-After header into milliseconds. Spec allows seconds
 * or HTTP-date — we support seconds only. Capped at 5 minutes so a
 * pathological hint doesn't lock us out indefinitely.
 */
function retryAfterMs(res: Response): number {
  const header = res.headers.get('Retry-After')
  if (!header) return 0
  const seconds = parseInt(header, 10)
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.min(seconds * 1000, 5 * 60_000)
}

async function request<T>(
  url: string,
  init: RequestInit = {},
  label = 'request',
): Promise<T> {
  // Circuit breaker check (#101). If the breaker is open we fail
  // fast WITHOUT contacting the server — the client should not be
  // hammering NocoDB during a cooldown. The error name is
  // CircuitOpenError so callers (Diary, Chat) can fall back to
  // cached data, suppress auto-reports, etc.
  const circuit = getCircuitState()
  if (circuit.open) {
    throw new CircuitOpenError(circuit.openUntil)
  }
  const maxAttempts = isIdempotent(init.method) ? MAX_IDEMPOTENT_ATTEMPTS : 1
  let lastErr: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // New AbortController PER ATTEMPT so a retry doesn't inherit the
    // previous attempt's timeout state. Caller-supplied init.signal
    // (if any) is chained — if the caller aborts, we propagate.
    const controller = new AbortController()
    const timeoutMs = timeoutFor(label)
    const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs)
    const callerSignal = init.signal
    const onCallerAbort = () => controller.abort(callerSignal?.reason)
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort(callerSignal.reason)
      else callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
    try {
      const authedHeaders = await withAuthHeader(init.headers)
      const res = await fetch(url, { ...init, headers: authedHeaders, signal: controller.signal })
      if (res.status === 401) {
        // #120 Phase E — JWT expired or revoked. Treat as a
        // terminal failure for this attempt; the AuthContext's
        // onAuthStateChange listener will surface the next auth
        // event. We do NOT redirect here because that would
        // create a global router dependency on this util. The
        // AuthGate's normal redirect path catches the signed-out
        // state on the next render.
        const text = await res.text().catch(() => '')
        noteUnauthorized(text)
        throw new Error(`${label} (401): ${text.slice(0, 200) || 'unauthorized'}`)
      }
      if (!res.ok) {
        if (isTransientStatus(res.status) && attempt < maxAttempts) {
          // Honor Retry-After when the server sends one — combined
          // with our exponential ladder, whichever is longer wins
          // (#101). On the FINAL attempt of a 429 chain, the
          // failure also feeds the circuit breaker below.
          const serverHint = retryAfterMs(res)
          const delay = Math.max(backoffDelay(attempt), serverHint)
          await new Promise((r) => setTimeout(r, delay))
          continue
        }
        // Final failed attempt — record on the circuit breaker
        // (#101). 429s after retries exhaust mean the throttler
        // really is hot; arming the breaker prevents the next 30s
        // of background requests from making it worse.
        noteCircuitFailure(res.status, retryAfterMs(res))
        const text = await res.text()
        let detail = text
        try {
          const j = JSON.parse(text) as { error?: string }
          if (j.error) detail = j.error
        } catch {
          // not JSON, keep raw text
        }
        throw new Error(`${label} (${res.status}): ${detail}`)
      }
      if (res.status === 204) {
        noteCircuitSuccess()
        return undefined as T
      }
      const json = (await res.json()) as T
      noteCircuitSuccess()
      return json
    } catch (err) {
      lastErr = err
      const isAbort = err instanceof DOMException && err.name === 'AbortError'
      const isTimeout =
        (err instanceof DOMException && err.name === 'TimeoutError') ||
        (err instanceof Error && /timeout/i.test(err.message))
      // Caller-initiated abort — propagate immediately.
      if (isAbort && callerSignal?.aborted) throw err
      // Our own timeout — retry like other transient failures.
      if (isTimeout && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, backoffDelay(attempt)))
        continue
      }
      if (isTimeout) {
        // Friendly translation (#104). The raw "timed out after Xs" /
        // "fetch is aborted" message used to surface to Joe verbatim.
        // #106: terminal timeouts on NocoDB-fronting endpoints feed
        // the breaker too. Previously the breaker only opened on
        // explicit 429 responses, so a 15s Diary hard-timeout never
        // incremented the counter and the breaker stayed closed
        // while every request hung. Treat timeouts as a 429
        // equivalent for breaker accounting.
        noteCircuitFailure(429)
        throw new Error(
          'That took too long — the database might be slow. Please try again.',
          { cause: err },
        )
      }
      if (isAbort) {
        // Same reasoning as the timeout branch (#106). An abort
        // triggered by our own controller during a NocoDB call
        // counts as a soft 429 so the breaker tracks failure rate
        // even when the request never completes.
        if (!callerSignal?.aborted) noteCircuitFailure(429)
        throw err
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, backoffDelay(attempt)))
        continue
      }
      if (err instanceof Error) {
        // Terminal network failure → also feed the breaker (#106).
        // Bare fetch failures during throttle storms used to bypass
        // breaker accounting because they manifested as DOMExceptions
        // / "Load failed" rather than HTTP 429.
        noteCircuitFailure(429)
        // Normalise the bare "Load failed" / "Failed to fetch" message so
        // the UI can show the operation that failed, not a one-liner the
        // user can't act on.
        if (!err.message || /^(Load failed|Failed to fetch|NetworkError)/i.test(err.message)) {
          throw new Error(`${label}: network error — check your connection`, { cause: err })
        }
        throw err
      }
      throw new Error(`${label}: ${String(err)}`, { cause: err })
    } finally {
      clearTimeout(timer)
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort)
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${label}: unknown error`)
}

/**
 * Stream the chat response, calling onPhase for each phase event
 * (devnote #103). Resolves to the final ChatResponse on the
 * stream's `event: final`. Throws on `event: error` or on a
 * non-2xx response.
 *
 * Replaces postChat — the /api/chat endpoint is now SSE-only.
 * Phase narration ("Reading your diary…", "Logging Chicken
 * Burrito…") drives the chat composer's live-status indicator
 * in real time, no NocoDB polling required.
 *
 * Timeout is the same 65s as the JSON version (covers the
 * server's maxDuration=60 with a small grace). Bypasses the
 * generic request() wrapper because that wrapper assumes a
 * single JSON response.
 */
/**
 * Callbacks for the streaming chat call (#103 + #113).
 *   - onPhase(label) — narration label updates ("Logging Chicken
 *     Burrito…"). Drives the live-status indicator.
 *   - onToken(text) — incremental content tokens from the AI's
 *     reply. Drives the progressive assistant bubble (#113).
 *   - onAssistantBoundary(kind) — 'start' when a new assistant
 *     message begins, 'end' when one ends. Lets the client reset
 *     the streaming buffer between tool-round iterations so each
 *     bubble accumulates independently.
 */
export interface ChatStreamCallbacks {
  onPhase: (label: string) => void
  onToken?: (text: string) => void
  onAssistantBoundary?: (kind: 'start' | 'end') => void
  /**
   * #142 — external abort signal. When the caller aborts (Stop
   * button), the in-flight fetch is cancelled cleanly. Combined
   * with the internal 65s timeout controller below, so either
   * timeout OR external abort terminates the stream.
   */
  signal?: AbortSignal
}

export async function postChatStream(
  body: ChatRequest,
  callbacksOrOnPhase:
    | ChatStreamCallbacks
    | ((label: string) => void),
): Promise<ChatResponse> {
  // Accept the legacy single-callback shape for backwards compat —
  // older call sites pass just onPhase as a positional arg.
  const callbacks: ChatStreamCallbacks =
    typeof callbacksOrOnPhase === 'function'
      ? { onPhase: callbacksOrOnPhase }
      : callbacksOrOnPhase
  // Client circuit breaker check (#101) — fail fast if the
  // breaker is open.
  const circuit = getCircuitState()
  if (circuit.open) throw new CircuitOpenError(circuit.openUntil)

  const controller = new AbortController()
  // #205 — IDLE timeout, not a hard cap. The old fixed 65s ceiling
  // aborted a turn that was actively streaming for >65s, flashing a
  // false "That took too long — the database might be slow" partway
  // through a long agentic action (the #205/#206 incident). Reset on
  // every chunk of bytes from the server, so the abort only fires after
  // 65s of genuine SILENCE (a hung connection). The server's own 55s
  // soft-watchdog + 60s function ceiling still bound a healthy turn, so
  // this only changes behavior for the long-but-alive case it was
  // wrongly killing.
  let timer: ReturnType<typeof setTimeout> | undefined
  const IDLE_TIMEOUT_MS = 65_000
  const resetIdleTimeout = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(
      () => controller.abort(new DOMException('timeout', 'TimeoutError')),
      IDLE_TIMEOUT_MS,
    )
  }
  resetIdleTimeout()
  // #142 — bridge the caller-supplied signal (Stop button) into the
  // internal controller. AbortSignal.any() isn't widely-supported
  // enough (Safari 17.4+) to rely on here, so we forward manually:
  // when the external signal aborts, propagate by aborting our
  // controller, which terminates the in-flight fetch + stream reader.
  // The forwarding listener is auto-detached when the controller's
  // own abort fires (timeout path) because that path goes through
  // the same code; cleanup happens in the finally block below.
  const externalSignal = callbacks.signal
  let detachExternal: (() => void) | null = null
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason ?? new DOMException('aborted', 'AbortError'))
    } else {
      const onExternalAbort = () => {
        controller.abort(externalSignal.reason ?? new DOMException('aborted', 'AbortError'))
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
      detachExternal = () => externalSignal.removeEventListener('abort', onExternalAbort)
    }
  }
  try {
    // #120 Phase E — same auth treatment as request(). When a
    // Supabase session is live, attach Authorization so the server
    // resolves the user via JWT instead of falling back to
    // service-role mode.
    const authedHeaders = await withAuthHeader({
      'content-type': 'application/json',
      accept: 'text/event-stream',
    })
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: authedHeaders,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (res.status === 401) {
      // Mirror request()'s 401 path — let AuthGate handle the
      // signed-out state on the next render rather than reaching
      // into the router here.
      const text = await res.text().catch(() => '')
      noteUnauthorized(text)
      throw new Error(`chat (401): ${text.slice(0, 200) || 'unauthorized'}`)
    }
    if (!res.ok) {
      noteCircuitFailure(res.status, retryAfterMs(res))
      const text = await res.text()
      // #126 — when the server rejects with a structured JSON body
      // carrying user_facing_hint (e.g. the too_many_images cap),
      // surface that string verbatim into the banner instead of the
      // raw "chat (400): {...json...}" wrapper. Falls through to the
      // raw fallback when the body isn't JSON or has no hint.
      let friendlyMessage: string | null = null
      try {
        const parsed = JSON.parse(text) as { user_facing_hint?: unknown }
        if (typeof parsed.user_facing_hint === 'string' && parsed.user_facing_hint.trim()) {
          friendlyMessage = parsed.user_facing_hint
        }
      } catch {
        // not JSON — keep friendlyMessage null, raw fallback below
      }
      throw new Error(friendlyMessage ?? `chat (${res.status}): ${text.slice(0, 500)}`)
    }
    if (!res.body) {
      throw new Error('chat: response had no streaming body')
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let final: ChatResponse | null = null
    let streamError: string | null = null
    // #203 — raw error carried alongside the user-facing `error`
    // event message. Forwarded onto the thrown Error so the chat
    // page can attach it to the auto-bug report detail.
    let streamDiagnostic: string | null = null

    const parseEventChunk = (chunk: string) => {
      // One SSE event per "\n\n"-separated chunk. Lines are
      // "event: <type>" and "data: <json>"; we tolerate either
      // ordering and missing event (defaults to "message").
      let eventType = 'message'
      let dataLine = ''
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event: ')) eventType = line.slice(7).trim()
        else if (line.startsWith('data: ')) dataLine = line.slice(6)
      }
      if (!dataLine) return
      let parsed: unknown
      try {
        parsed = JSON.parse(dataLine)
      } catch {
        return
      }
      if (eventType === 'phase' && parsed && typeof parsed === 'object') {
        const label = (parsed as { label?: unknown }).label
        if (typeof label === 'string') callbacks.onPhase(label)
      } else if (eventType === 'token' && parsed && typeof parsed === 'object') {
        const text = (parsed as { text?: unknown }).text
        if (typeof text === 'string' && callbacks.onToken) callbacks.onToken(text)
      } else if (eventType === 'assistant_start') {
        callbacks.onAssistantBoundary?.('start')
      } else if (eventType === 'assistant_end') {
        callbacks.onAssistantBoundary?.('end')
      } else if (eventType === 'final') {
        final = parsed as ChatResponse
      } else if (eventType === 'error') {
        const msg = (parsed as { message?: unknown }).message
        streamError = typeof msg === 'string' ? msg : 'chat stream error'
        const diag = (parsed as { diagnostic?: unknown }).diagnostic
        if (typeof diag === 'string' && diag) streamDiagnostic = diag
      }
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      // #205 — bytes arrived: the stream is alive, push the idle
      // timeout back another window.
      resetIdleTimeout()
      buffer += decoder.decode(value, { stream: true })
      while (true) {
        const idx = buffer.indexOf('\n\n')
        if (idx < 0) break
        const chunk = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        parseEventChunk(chunk)
      }
    }
    // Flush any trailing partial chunk in case the server didn't
    // terminate with \n\n (e.g. function killed mid-emit).
    if (buffer.trim()) parseEventChunk(buffer)

    if (streamError) {
      // #203 — attach the server's raw diagnostic (if any) so the
      // chat page's catch can forward it to the auto-bug report. The
      // thrown message stays user-facing; the diagnostic is a
      // sidecar property, never rendered in the banner.
      const e = new Error(`chat: ${streamError}`)
      if (streamDiagnostic) (e as Error & { diagnostic?: string }).diagnostic = streamDiagnostic
      throw e
    }
    if (!final) {
      // #134 — when the server's soft watchdog doesn't fire in time
      // (network blip, Vercel runtime kill, mid-stream socket reset)
      // the stream closes without `final` OR `error`. Translate the
      // raw symptom to a user-actionable sentence here so the chat
      // banner reads like a recoverable hiccup, not a developer log.
      throw new Error(
        'AI response was interrupted. Your message is saved — try again, or break it into smaller asks.',
      )
    }
    noteCircuitSuccess()
    return final
  } catch (err) {
    // Friendlier timeout/abort messages (#104). Joe was seeing
    // raw "fetch is aborted" / "TimeoutError" surface in the
    // chat error banner. Translate to actionable English.
    // #142 — when the caller's external signal fired (Stop button),
    // surface a distinct, recognizable error so the caller can
    // swallow it silently rather than show a red banner. Detected
    // by the external signal being aborted at the moment we catch.
    if (externalSignal?.aborted) {
      throw new Error('chat: stopped by user', { cause: err })
    }
    if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error(
        'That took too long — the database might be slow. Please try again.',
        { cause: err },
      )
    }
    if (err instanceof Error && /Load failed|Failed to fetch|NetworkError|fetch.*abort/i.test(err.message)) {
      throw new Error(
        err.message.toLowerCase().includes('abort')
          ? 'That took too long — the database might be slow. Please try again.'
          : 'Network error — check your connection.',
        { cause: err },
      )
    }
    throw err
  } finally {
    clearTimeout(timer)
    if (detachExternal) detachExternal()
  }
}

/**
 * Fetch every chat message row in chronological order.
 *
 * #109 Phase 1.4 — concurrent callers share a single in-flight
 * request. The Chat component has FOUR places that may trigger
 * listChatMessages on a single PWA resume (mount effect, visibility
 * listener, focus listener, placeholder-leak guard). Pre-Phase 1
 * those could pile up — even with the visibility/focus debounce
 * from 1.2, mount + post-send + placeholder can still hit within
 * the same second. The module-level "ongoing" promise lets any
 * caller arriving while a fetch is in flight subscribe to that
 * fetch's result instead of starting a new one.
 *
 * Caller-supplied AbortSignal is honored on first invocation but
 * NOT propagated to the shared fetch when piggybacking — aborting
 * one piggy caller can't cancel the work for others. If you need
 * an abort-respecting fetch, you'll get the shared one's result;
 * if the underlying fetch hasn't started yet your signal can still
 * abort.
 */
let inflightChatHistory: Promise<ChatHistoryRow[]> | null = null

export async function listChatMessages(opts: { signal?: AbortSignal } = {}): Promise<ChatHistoryRow[]> {
  if (inflightChatHistory) {
    // Piggyback. Caller's signal can't cancel the shared fetch,
    // but they can ignore the result by checking signal.aborted
    // when the promise resolves.
    return inflightChatHistory
  }
  inflightChatHistory = (async () => {
    try {
      const json = await request<{ list?: ChatHistoryRow[] }>(
        '/api/chathistory',
        opts.signal ? { signal: opts.signal } : {},
        'listChatMessages',
      )
      return json.list ?? []
    } finally {
      // Release the slot when settled so the NEXT call (e.g.
      // after a chat send) starts a fresh request.
      inflightChatHistory = null
    }
  })()
  return inflightChatHistory
}

export async function listEntries(
  params: { from?: string; to?: string; offsetMinutes?: number },
  opts: { signal?: AbortSignal } = {},
): Promise<FoodEntry[]> {
  const search = new URLSearchParams()
  if (params.from) search.set('from', params.from)
  if (params.to) search.set('to', params.to)
  // #131b — pass the user's local-TZ offset so the server can do an
  // exact local-day-to-UTC-instant translation instead of widening +
  // post-filtering. Fixes the late-evening-entry-on-wrong-day class of
  // bugs (Joe's pot roast: stored as 2026-06-13T00:57Z, intended local
  // June 12 EDT, was being filtered out of the June 12 Diary view).
  // Server falls back to the legacy exactDate path when this param is
  // absent.
  if (typeof params.offsetMinutes === 'number' && Number.isFinite(params.offsetMinutes)) {
    search.set('offsetMinutes', String(params.offsetMinutes))
  }
  const json = await request<{ list?: FoodEntry[] }>(
    `/api/entries?${search}`,
    opts.signal ? { signal: opts.signal } : {},
    'listEntries',
  )
  return json.list ?? []
}

export async function createEntry(entry: Omit<FoodEntry, 'Id'>): Promise<FoodEntry> {
  return request<FoodEntry>(
    '/api/entries',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(entry),
    },
    'createEntry',
  )
}

export async function updateEntry(id: number, patch: Partial<FoodEntry>): Promise<FoodEntry> {
  return request<FoodEntry>(
    `/api/entries/${id}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    },
    'updateEntry',
  )
}

export async function deleteEntry(id: number): Promise<void> {
  await request<void>(`/api/entries/${id}`, { method: 'DELETE' }, 'deleteEntry')
}

/**
 * Upload a single image data URL to NocoDB storage, returning the
 * resulting attachment metadata (devnote #67). Used by the chat compose
 * flow to pre-upload images BEFORE calling /api/chat so the chat-call
 * body never contains inline image bytes.
 *
 * Each call sends one image (~250 KB after compression), well under
 * Vercel's ~4.5 MB function-payload limit. The endpoint deliberately
 * accepts a single image per request — batching would put us right
 * back at the limit we're trying to avoid.
 */
export async function uploadImage(dataUrl: string): Promise<NocoAttachmentMeta> {
  const json = await request<{ attachment: NocoAttachmentMeta }>(
    '/api/upload-images',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: dataUrl }),
    },
    'uploadImage',
  )
  return json.attachment
}

/**
 * Persist a synthetic chat event for a UI-driven action so it renders
 * as an EventCard alongside AI-driven actions (devnote #66). Currently
 * supports `manual_delete`. The endpoint writes assistant + tool rows
 * to ChatHistory but does NOT trigger the LLM — it's a pure database
 * write. The next chat fetch surfaces the new card.
 */
export async function recordManualDeletionEvent(entry: FoodEntry): Promise<void> {
  await request<{ ok: boolean }>(
    '/api/chat-event',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'manual_delete', entry }),
    },
    'recordManualDeletionEvent',
  )
}

/**
 * #144 — user-facing "What's new" feed. Filtered + projected on the
 * server (only Status=fixed, Severity≥medium, Type in [bug, feature],
 * last 60 days). Server caches the result for 5 minutes so cold-start
 * is the only place this hits the DB.
 */
export async function getChangelog(): Promise<ChangelogEntry[]> {
  const json = await request<{ entries?: ChangelogEntry[] }>(
    '/api/devnotes/changelog',
    {},
    'getChangelog',
  )
  return json.entries ?? []
}

export async function listDevNotes(params: {
  status?: DevNote['Status']
  type?: DevNote['Type']
} = {}): Promise<DevNote[]> {
  const search = new URLSearchParams()
  if (params.status) search.set('status', params.status)
  if (params.type) search.set('type', params.type)
  const json = await request<{ list?: DevNote[] }>(
    `/api/devnotes?${search}`,
    {},
    'listDevNotes',
  )
  return json.list ?? []
}

export async function createDevNote(note: {
  title: string
  description?: string
  type: DevNote['Type']
  severity?: DevNote['Severity']
  page?: string
  userAgent?: string
  source?: 'manual' | 'ai' | 'auto'
  /**
   * Inline base64 data URLs to upload as NocoDB attachments. The server
   * pipes each through the storage upload endpoint and stores the resulting
   * metadata on the Attachment column.
   */
  attachmentDataUrls?: string[]
}): Promise<DevNote> {
  return request<DevNote>(
    '/api/devnotes',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(note),
    },
    'createDevNote',
  )
}

export async function updateDevNote(id: number, patch: Partial<DevNote>): Promise<DevNote> {
  return request<DevNote>(
    `/api/devnotes/${id}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    },
    'updateDevNote',
  )
}

export async function deleteDevNote(id: number): Promise<void> {
  await request<void>(`/api/devnotes/${id}`, { method: 'DELETE' }, 'deleteDevNote')
}

// ───── Meals (saved-meal templates, devnote #55) ─────────────────────

export interface MealCreateInput {
  title: string
  description?: string
  calories: number
  protein: number
  carbs: number
  fat: number
  tags?: string
  /** Inline base64 data URLs to upload as photo attachments. */
  photoDataUrls?: string[]
}

export type MealUpdateInput = Partial<MealCreateInput>

export async function listMeals(params: {
  query?: string
  sort?: 'recent' | 'usage'
} = {}): Promise<Meal[]> {
  const search = new URLSearchParams()
  if (params.query) search.set('query', params.query)
  if (params.sort) search.set('sort', params.sort)
  const json = await request<{ list?: Meal[] }>(
    `/api/meals?${search}`,
    {},
    'listMeals',
  )
  return json.list ?? []
}

export async function createMeal(input: MealCreateInput): Promise<Meal> {
  return request<Meal>(
    '/api/meals',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    'createMeal',
  )
}

export async function updateMeal(id: number, patch: MealUpdateInput): Promise<Meal> {
  return request<Meal>(
    `/api/meals/${id}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    },
    'updateMeal',
  )
}

export async function deleteMeal(id: number): Promise<void> {
  await request<void>(`/api/meals/${id}`, { method: 'DELETE' }, 'deleteMeal')
}

/** One weight reading (WeightSamples). `lbs` is computed by the server from Weight_kg. */
export interface WeightRow {
  Id: number
  Date: string
  Weight_kg: number
  lbs: number
  Source?: string | null
}

export async function listWeights(params: { from?: string; to?: string; offsetMinutes?: number } = {}): Promise<WeightRow[]> {
  const search = new URLSearchParams()
  if (params.from) search.set("from", params.from)
  if (params.to) search.set("to", params.to)
  if (typeof params.offsetMinutes === "number") search.set("offsetMinutes", String(params.offsetMinutes))
  const json = await request<{ list?: WeightRow[] }>(`/api/weights?${search}`, {}, "listWeights")
  return json.list ?? []
}

export async function addWeight(input: { date: string; lbs: number; source?: string }): Promise<WeightRow> {
  const json = await request<{ entry: WeightRow }>(
    "/api/weights",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) },
    "addWeight",
  )
  return json.entry
}

export async function deleteWeight(id: number): Promise<void> {
  await request<unknown>(`/api/weights/${id}`, { method: "DELETE" }, "deleteWeight")
}

/** Apple Health readings up to the server (idempotent by HealthKit uuid). */
export async function uploadWeightSamples(samples: Array<{ uuid: string; date: string; kg: number; source?: string }>): Promise<number> {
  if (!samples.length) return 0
  const json = await request<{ added: number }>(
    "/api/weights",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ samples }) },
    "uploadWeightSamples",
  )
  return json.added
}
