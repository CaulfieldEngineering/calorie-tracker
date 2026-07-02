import type { ChatMessage, ChatTextPart } from './types'

/**
 * Plain-text preview of a message's content for the queue chip
 * (devnote #78). Falls back to a "(N photos)" placeholder when the
 * message has no text portion — image-only queued messages still
 * need a readable label in the queue list.
 *
 * Extracted from Chat.tsx for direct unit testing (devnote #83
 * batch 4) — importing Chat.tsx in a test would drag in the entire
 * page tree.
 */
export function previewText(content: ChatMessage['content']): string {
  if (content == null) return ''
  if (typeof content === 'string') return content
  const textParts = content
    .filter(
      (p): p is ChatTextPart =>
        p.type === 'text' && typeof p.text === 'string',
    )
    .map((p) => p.text.trim())
    .filter(Boolean)
  if (textParts.length > 0) return textParts.join(' ')
  const imageCount = content.filter((p) => p.type === 'image_url').length
  if (imageCount > 0) return `(${imageCount} photo${imageCount === 1 ? '' : 's'})`
  return ''
}

/**
 * The exact copy shown by the client's 120s pending-watchdog when a
 * turn outruns its budget (#100 → #146 → #200). Hoisted to a shared
 * constant so the watchdog (which SETS it) and the suppression logic
 * (which decides when it must NOT be visible) reference the SAME
 * string — the #200 fix keys the timeout-banner-specific suppression
 * off message identity, so a drift between the two sites would
 * silently re-open the bug.
 */
export const TIMEOUT_BANNER_MESSAGE =
  "That took longer than expected. Your message went through — give it a moment, or send it again if you don't see a reply."

/**
 * Mirror of ChatItem's `hasContent` render gate: does this message
 * carry something a user would actually see in a bubble? A trimmed
 * non-empty string, or a non-empty content-parts array (text/image).
 * null / empty-string / empty-array → false.
 */
function messageHasVisibleContent(content: ChatMessage['content']): boolean {
  if (typeof content === 'string') return content.trim().length > 0
  return Array.isArray(content) && content.length > 0
}

/**
 * Is the most recent *user-visible* message a finished assistant
 * reply? (#200)
 *
 * "User-visible" skips trailing `tool` rows — those are internal
 * result payloads the renderer never shows directly (EventCards read
 * them out of band), so they're never the message the user perceives
 * as "the last thing on screen". The first non-tool message from the
 * end decides: it counts as a reply only when it's an assistant
 * message with visible content.
 *
 * This is the canonical "there IS clearly a successful response on
 * screen" signal. The optimistic user bubble that fireMessage adds at
 * send time guarantees that, immediately after a send, the last
 * non-tool message is the *user's* message — so this returns false
 * until a genuine reply for the current turn lands. It only flips true
 * once the assistant's text actually arrives. That makes it safe to
 * use as a hard gate on the soft-timeout banner: a stuck/empty turn
 * (assistant tool-call with no text, or just the user bubble) still
 * reads as "no reply yet" and the warning is allowed to show.
 */
export function hasVisibleAssistantReply(messages: ChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'tool') continue
    return m.role === 'assistant' && messageHasVisibleContent(m.content)
  }
  return false
}

/**
 * Pending-watchdog thresholds (#205).
 *  - MIN_ELAPSED: the existing 120s floor — the turn must have been
 *    in flight at least this long.
 *  - QUIET: the assistant must have been SILENT (no streamed token,
 *    no tool call/result, no SSE event) for at least this long. A
 *    long multi-step agentic action keeps poking the activity clock
 *    every few seconds, so the watchdog never trips while work is
 *    visibly in flight — it only fires when the turn is genuinely
 *    stuck. The server races each tool against a 10s timeout, so 30s
 *    of true silence reliably means "hung", not "a slow tool".
 */
export const WATCHDOG_MIN_ELAPSED_MS = 120_000
export const WATCHDOG_QUIET_MS = 30_000

/**
 * Decide whether the pending watchdog should fire the soft-timeout
 * banner (#205, refining #146/#200).
 *
 * Fires only when ALL three hold:
 *   1. at least `minElapsedMs` since the turn started, AND
 *   2. the assistant has been silent for at least `quietMs` (no token
 *      streamed / tool fired / SSE event), AND
 *   3. there is no finished assistant reply on screen (#200 invariant).
 *
 * (1)+(2) together are the fix for Joe's flicker: during a long agentic
 * run the assistant streams tokens and fires tools continuously, so
 * `lastActivityAt` stays fresh and the banner never shows — but a turn
 * that truly hangs (silent 30s+ past the 120s floor) still surfaces the
 * warning, per the "don't suppress genuine stalls" guardrail.
 */
export function shouldFireTimeoutWatchdog(opts: {
  now: number
  pendingSince: number
  lastActivityAt: number
  messages: ChatMessage[]
  minElapsedMs?: number
  quietMs?: number
}): boolean {
  const minElapsed = opts.minElapsedMs ?? WATCHDOG_MIN_ELAPSED_MS
  const quiet = opts.quietMs ?? WATCHDOG_QUIET_MS
  if (opts.now - opts.pendingSince < minElapsed) return false
  if (opts.now - opts.lastActivityAt < quiet) return false
  if (hasVisibleAssistantReply(opts.messages)) return false
  return true
}

/**
 * Gap threshold for same-day chat dividers (#75). 1 hour matches
 * iMessage / Instagram DM behavior — only surface a divider when
 * there's a meaningful break.
 */
export const SAME_BUCKET_MS = 60 * 60 * 1000

/**
 * Classify the divider between two consecutive messages.
 *  - 'day'  → the message starts a new calendar day (or is the first of
 *    the render pass / follows an untimestamped message). Rendered as a
 *    full-width rule so day boundaries are unmissable — the user starts
 *    each morning mid-thread without any "good morning" message.
 *  - 'time' → same day, but the gap exceeds SAME_BUCKET_MS. Rendered as
 *    the original subtle centered time label.
 *  - null   → no divider.
 */
export function dividerKind(prev: number | null, curr: number): 'day' | 'time' | null {
  if (prev == null) return 'day'
  if (!Number.isFinite(curr) || curr <= 0) return null
  if (!Number.isFinite(prev) || prev <= 0) return 'day'
  if (new Date(prev).toDateString() !== new Date(curr).toDateString()) return 'day'
  return curr - prev > SAME_BUCKET_MS ? 'time' : null
}

/**
 * Decide whether a divider should appear between two consecutive
 * messages (#75). Returns true when:
 *  - There's no previous message (first divider in render pass).
 *  - The two messages are on different calendar days.
 *  - The same-day gap exceeds SAME_BUCKET_MS.
 */
export function shouldShowDivider(prev: number | null, curr: number): boolean {
  return dividerKind(prev, curr) !== null
}

/**
 * Label for a 'day' divider — date only (times live in the same-day
 * dividers and each bubble's hover timestamp). "Today" / "Yesterday",
 * weekday inside a week, absolute with year beyond that.
 */
export function formatDayDivider(curr: number, now?: Date): string {
  const d = new Date(curr)
  const today = now ?? new Date()
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
  if (sameDay(d, today)) return 'Today'
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (sameDay(d, yesterday)) return 'Yesterday'
  const ageDays = Math.floor((today.getTime() - d.getTime()) / 86400000)
  if (ageDays < 7) return d.toLocaleDateString(undefined, { weekday: 'long' })
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Render the divider label (#75).
 *
 *  - First divider of the session (prev == null) → ALWAYS absolute
 *    "May 10, 2026 · 3:47 PM" so the user has a hard time anchor
 *    when loading a stale chat.
 *  - New day (prev exists, different date): relative for the last
 *    week (Today / Yesterday / weekday), absolute beyond ("May 10,
 *    2026" — includes year so an older chat doesn't read as
 *    ambiguous).
 *  - Same day, gap above threshold → time only ("3:47 PM").
 *
 * `now` is injectable so tests can pin "today" without timezone
 * gymnastics. Production callers leave it undefined.
 */
export function formatDivider(curr: number, prev: number | null, now?: Date): string {
  const d = new Date(curr)
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const today = now ?? new Date()
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

  if (prev == null) {
    const ds = d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
    return `${ds} · ${time}`
  }

  const isNewDay = !sameDay(new Date(prev), d)
  if (isNewDay) {
    if (sameDay(d, today)) return `Today ${time}`
    const yesterday = new Date(today)
    yesterday.setDate(today.getDate() - 1)
    if (sameDay(d, yesterday)) return `Yesterday ${time}`
    const ageDays = Math.floor((today.getTime() - d.getTime()) / 86400000)
    if (ageDays < 7) {
      const wd = d.toLocaleDateString(undefined, { weekday: 'long' })
      return `${wd} ${time}`
    }
    const ds = d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
    return `${ds} ${time}`
  }
  return time
}
