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
 * Gap threshold for same-day chat dividers (#75). 1 hour matches
 * iMessage / Instagram DM behavior — only surface a divider when
 * there's a meaningful break.
 */
export const SAME_BUCKET_MS = 60 * 60 * 1000

/**
 * Decide whether a divider should appear between two consecutive
 * messages (#75). Returns true when:
 *  - There's no previous message (first divider in render pass).
 *  - The two messages are on different calendar days.
 *  - The same-day gap exceeds SAME_BUCKET_MS.
 */
export function shouldShowDivider(prev: number | null, curr: number): boolean {
  if (prev == null) return true
  if (!Number.isFinite(curr) || curr <= 0) return false
  if (!Number.isFinite(prev) || prev <= 0) return true
  if (new Date(prev).toDateString() !== new Date(curr).toDateString()) return true
  return curr - prev > SAME_BUCKET_MS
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
