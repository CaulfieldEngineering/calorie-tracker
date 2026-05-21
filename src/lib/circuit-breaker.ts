/**
 * Client-side circuit breaker for the NocoDB throttle storm
 * (devnote #101).
 *
 * Discovered behaviour: NocoDB Cloud's throttler doesn't just rate-
 * limit, it ESCALATES when a client keeps retrying. Three probes
 * spaced 5s + 20s apart all returned 429 with Retry-After=10/5/20,
 * meaning the cooldown never completes while we keep hammering it.
 * The client's own retry layer (request() with 4 attempts on
 * idempotent verbs) plus the chat history poll + diary fetch +
 * focus/visibility refetch was keeping the bucket permanently
 * arm-lit.
 *
 * The breaker has two states:
 *   - CLOSED — normal operation, requests pass through.
 *   - OPEN — too many consecutive 429s observed; all requests fail
 *     fast with a circuit-open error for a cooldown window. User-
 *     initiated retries can probe the circuit (half-open) to close
 *     it early on a successful response.
 *
 * Module-level state (per-tab). Subscribers are React components
 * that need to render the "circuit open" banner.
 *
 * Why client-side: the server retry layer (api/_lib/nocodb.ts) is
 * already 8-attempt + Retry-After-aware (#99). The client problem
 * is DIFFERENT — the client makes MANY independent requests (chat
 * poll, history sync, diary fetch, send) that each hit the
 * server's retry layer. If the server is stuck in a long backoff,
 * every client request waits the full ladder before failing.
 * Better to fail fast on the client and let the user decide when
 * to probe again.
 */

const FAIL_THRESHOLD = 3
/** Minimum open-circuit duration. Real cooldown extends if the server's
 * Retry-After hint is longer. */
const MIN_OPEN_MS = 5 * 60_000

let consecutive429s = 0
let openUntil = 0
const listeners = new Set<() => void>()

function notify(): void {
  for (const cb of listeners) {
    try {
      cb()
    } catch {
      /* ignore listener errors — they shouldn't break the breaker */
    }
  }
}

/**
 * Record a request outcome. Call from the request() wrapper after
 * every response.
 */
export function noteFailure(status: number, retryAfterMs = 0): void {
  if (status !== 429) {
    // Non-429 failures don't count — we only fire the breaker on
    // the specific throttle case. Other errors are visible to the
    // user via the normal error surface.
    return
  }
  consecutive429s++
  if (consecutive429s >= FAIL_THRESHOLD) {
    const until = Date.now() + Math.max(MIN_OPEN_MS, retryAfterMs)
    if (until > openUntil) {
      openUntil = until
      notify()
    }
  }
}

/**
 * Record a successful request. Resets the 429 counter and closes
 * the circuit early if it was open.
 */
export function noteSuccess(): void {
  if (consecutive429s > 0 || openUntil > 0) {
    consecutive429s = 0
    openUntil = 0
    notify()
  }
}

export interface CircuitState {
  /** True when requests should fail fast. */
  open: boolean
  /** Epoch ms when the circuit will allow auto-probes again (0 when closed). */
  openUntil: number
}

export function getCircuitState(): CircuitState {
  const now = Date.now()
  if (openUntil > now) return { open: true, openUntil }
  if (openUntil > 0) {
    // Cooldown expired since the last setter; lazy-close.
    openUntil = 0
    consecutive429s = 0
  }
  return { open: false, openUntil: 0 }
}

/**
 * Force the circuit closed (or attempt a half-open probe). Called
 * from the "Retry now" button in the UI. Doesn't actually probe
 * the server — just clears local state so the next request can
 * attempt. If that request also 429s, the breaker reopens.
 */
export function manualClose(): void {
  if (openUntil > 0 || consecutive429s > 0) {
    consecutive429s = 0
    openUntil = 0
    notify()
  }
}

export function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** Error thrown by request() when the circuit is open. Distinguished
 *  by name so callers can fall back to cache, suppress reports, etc. */
export class CircuitOpenError extends Error {
  readonly name = 'CircuitOpenError'
  readonly openUntil: number
  constructor(openUntil: number) {
    const seconds = Math.max(1, Math.ceil((openUntil - Date.now()) / 1000))
    super(`Server is throttling; paused for ${seconds}s.`)
    this.openUntil = openUntil
  }
}
