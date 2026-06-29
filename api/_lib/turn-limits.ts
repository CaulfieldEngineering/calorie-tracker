/**
 * Single source of truth for per-turn duration + iteration limits
 * (feat/server-side-turn-resilience).
 *
 * Joe is on Vercel **Hobby** (60s function ceiling) and will upgrade to
 * **Pro** (300s) "but not tonight." So the duration limit lives in ONE
 * constant here; everything downstream DERIVES from it — never hardcode
 * 55_000 / 60_000 again.
 *
 * ┌─────────────────────────────────────────────────────────────────┐
 * │ SINGLE-KNOB SWITCH TO PRO                                          │
 * │   1. set MAX_TURN_DURATION_MS below to 300_000 (Pro) / 800_000 (Ent)│
 * │   2. set the maxDuration LITERAL in api/chat.ts to match (300/800) │
 * │      — Vercel reads `export const config = { maxDuration }` by      │
 * │      STATIC analysis at build time, so that one value must be a     │
 * │      literal and can't be imported. chat.ts asserts the two agree  │
 * │      at module load and logs loudly on drift.                      │
 * │   3. redeploy. No other code changes.                              │
 * └─────────────────────────────────────────────────────────────────┘
 */

/** THE KNOB. Hobby = 60_000. Pro = 300_000. Enterprise = 800_000. */
export const MAX_TURN_DURATION_MS = 60_000

/** Vercel `config.maxDuration` is in SECONDS — chat.ts mirrors this literal. */
export const MAX_TURN_DURATION_S = Math.floor(MAX_TURN_DURATION_MS / 1000)

/**
 * How far BEFORE the hard kill the soft-watchdog aborts the model stream
 * so the turn can exit gracefully (emit a continuation / partial) instead
 * of getting SIGTERM'd. Derived soft-timeout is always offset below the
 * ceiling, at any maxDuration.
 */
export const SOFT_TIMEOUT_OFFSET_MS = 5_000
export const SOFT_TIMEOUT_MS = MAX_TURN_DURATION_MS - SOFT_TIMEOUT_OFFSET_MS

/**
 * Per-invocation model↔tool round cap. Raised 8 → 25 so genuine agentic
 * turns ("plan my meals for the week") never hit it; meal logs use 1-3.
 * On Hobby the 55s soft-timeout ends a turn well before 25 rounds; the
 * higher cap mainly matters once maxDuration rises on Pro.
 */
export const MAX_TOOL_ROUNDS = 25

/**
 * Runaway-loop guard: refuse to call the model if there are already this
 * many consecutive assistant rows since the last user row in DB history.
 *
 * MUST stay ABOVE MAX_TOOL_ROUNDS — a single legit turn persists one
 * assistant row per round, so a 25-round turn writes ~25 consecutive
 * assistants; at the old value of 10 the guard would trip on the next
 * auto-continue and abort a healthy long turn. 30 = MAX_TOOL_ROUNDS + a
 * little headroom for auto-continue stitching, still far below any real
 * retry storm.
 */
export const MAX_CONSECUTIVE_ASSISTANTS = MAX_TOOL_ROUNDS + 5
