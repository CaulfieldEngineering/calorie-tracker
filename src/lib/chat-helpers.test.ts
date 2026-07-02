import { describe, it, expect } from 'vitest'
import {
  dividerKind,
  formatDayDivider,
  previewText,
  shouldShowDivider,
  formatDivider,
  SAME_BUCKET_MS,
  TIMEOUT_BANNER_MESSAGE,
  hasVisibleAssistantReply,
  shouldFireTimeoutWatchdog,
} from './chat-helpers'
import type { ChatMessage } from './types'

/**
 * Regression coverage for the date-divider thresholds (#75) and
 * previewText (#78).
 *
 * The bugs we're guarding against:
 *  - shouldShowDivider firing too often (15-min threshold instead of 1h)
 *  - shouldShowDivider missing a day-boundary divider
 *  - formatDivider returning relative labels for the first divider
 *    (should be absolute)
 *  - formatDivider missing the year on >7-day-old dates
 *  - previewText returning empty string for image-only messages
 */

describe('shouldShowDivider', () => {
  it('shows a divider for the first message', () => {
    expect(shouldShowDivider(null, 1_700_000_000_000)).toBe(true)
  })

  it('hides a divider when the gap is under one hour', () => {
    const t1 = new Date('2026-05-17T12:00:00Z').getTime()
    const t2 = t1 + 59 * 60 * 1000 // 59 minutes later
    expect(shouldShowDivider(t1, t2)).toBe(false)
  })

  it('shows a divider when the same-day gap exceeds one hour', () => {
    const t1 = new Date('2026-05-17T12:00:00Z').getTime()
    const t2 = t1 + 61 * 60 * 1000
    expect(shouldShowDivider(t1, t2)).toBe(true)
  })

  it('shows a divider across a calendar-day boundary even if the gap is short', () => {
    const t1 = new Date('2026-05-17T23:59:00Z').getTime()
    const t2 = new Date('2026-05-18T00:01:00Z').getTime()
    // Same local day depends on TZ; pick UTC times where both timezones agree.
    // Either way, if toDateString differs the function returns true.
    if (new Date(t1).toDateString() !== new Date(t2).toDateString()) {
      expect(shouldShowDivider(t1, t2)).toBe(true)
    }
  })

  it('SAME_BUCKET_MS is exactly 1 hour', () => {
    expect(SAME_BUCKET_MS).toBe(60 * 60 * 1000)
  })
})

describe('dividerKind', () => {
  it("classifies the first message as 'day'", () => {
    expect(dividerKind(null, 1_700_000_000_000)).toBe('day')
  })

  it('returns null when the same-day gap is under one hour', () => {
    const t1 = new Date('2026-05-17T12:00:00Z').getTime()
    expect(dividerKind(t1, t1 + 59 * 60 * 1000)).toBeNull()
  })

  it("classifies a same-day gap over one hour as 'time'", () => {
    const t1 = new Date('2026-05-17T12:00:00Z').getTime()
    expect(dividerKind(t1, t1 + 61 * 60 * 1000)).toBe('time')
  })

  it("classifies a calendar-day change as 'day' even on a short gap", () => {
    const t1 = new Date('2026-05-17T23:59:00').getTime() // local times — day
    const t2 = new Date('2026-05-18T00:01:00').getTime() // boundary is local
    expect(dividerKind(t1, t2)).toBe('day')
  })

  it('agrees with shouldShowDivider', () => {
    const t1 = new Date('2026-05-17T12:00:00Z').getTime()
    for (const t2 of [t1 + 10_000, t1 + 61 * 60 * 1000, t1 + 30 * 60 * 60 * 1000]) {
      expect(shouldShowDivider(t1, t2)).toBe(dividerKind(t1, t2) !== null)
    }
  })
})

describe('formatDayDivider', () => {
  // Pin "now" so the relative labels are stable. Local-midday avoids any
  // date-boundary ambiguity.
  const now = new Date('2026-05-17T12:00:00')

  it("labels the current day 'Today' (date only, no time)", () => {
    expect(formatDayDivider(new Date('2026-05-17T08:30:00').getTime(), now)).toBe('Today')
  })

  it("labels the previous day 'Yesterday'", () => {
    expect(formatDayDivider(new Date('2026-05-16T21:00:00').getTime(), now)).toBe('Yesterday')
  })

  it('uses the weekday inside a week', () => {
    const ts = new Date('2026-05-13T10:00:00').getTime()
    expect(formatDayDivider(ts, now)).toBe(
      new Date(ts).toLocaleDateString(undefined, { weekday: 'long' }),
    )
  })

  it('uses an absolute date with year beyond a week', () => {
    const ts = new Date('2026-04-02T10:00:00').getTime()
    expect(formatDayDivider(ts, now)).toBe(
      new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
    )
  })
})

describe('formatDivider', () => {
  it('uses absolute date+time when prev is null', () => {
    const ts = new Date('2026-05-17T14:47:00Z').getTime()
    const label = formatDivider(ts, null)
    expect(label).toMatch(/2026/) // year present
    expect(label).toContain('·')
  })

  it('uses relative "Today" on the first divider after crossing into today', () => {
    // prev was on a prior day; curr is on the same day as `now` →
    // day boundary triggers the Today/Yesterday/weekday branch.
    const now = new Date('2026-05-17T18:00:00')
    const curr = new Date('2026-05-17T09:00:00').getTime()
    const prev = new Date('2026-05-16T22:00:00').getTime()
    expect(formatDivider(curr, prev, now)).toMatch(/^Today /)
  })

  it('uses relative "Yesterday" when one day before `now`', () => {
    const now = new Date('2026-05-17T12:00:00')
    const curr = new Date('2026-05-16T15:30:00').getTime()
    const prev = new Date('2026-05-15T10:00:00').getTime()
    expect(formatDivider(curr, prev, now)).toMatch(/^Yesterday /)
  })

  it('uses weekday for dates within the last week', () => {
    const now = new Date('2026-05-17T12:00:00')
    const curr = new Date('2026-05-14T15:30:00').getTime() // 3 days ago
    const prev = new Date('2026-05-10T10:00:00').getTime()
    const label = formatDivider(curr, prev, now)
    // Should contain a weekday name (English locale) + time
    expect(label).toMatch(/(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) /)
  })

  it('includes the year for dates older than a week', () => {
    const now = new Date('2026-05-17T12:00:00')
    const curr = new Date('2026-01-10T15:30:00').getTime() // 4 months ago
    const prev = new Date('2026-01-09T10:00:00').getTime()
    expect(formatDivider(curr, prev, now)).toMatch(/2026/)
  })

  it('shows time only for same-day gap', () => {
    const now = new Date('2026-05-17T18:00:00')
    const curr = new Date('2026-05-17T15:30:00').getTime()
    const prev = new Date('2026-05-17T10:00:00').getTime()
    const label = formatDivider(curr, prev, now)
    // No date prefix (no month name, no Today/Yesterday)
    expect(label).not.toMatch(/Today|Yesterday|May|Jan/)
    expect(label).toMatch(/\d/)
  })
})

describe('previewText', () => {
  it('empty content → empty string', () => {
    expect(previewText(null)).toBe('')
  })

  it('string content → the string', () => {
    expect(previewText('hello world')).toBe('hello world')
  })

  it('text parts only → joined text', () => {
    expect(
      previewText([
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' },
      ]),
    ).toBe('first second')
  })

  it('image-only content → (N photos) fallback', () => {
    expect(
      previewText([
        { type: 'image_url', image_url: { url: 'https://a' } },
        { type: 'image_url', image_url: { url: 'https://b' } },
      ]),
    ).toBe('(2 photos)')
  })

  it('single image → singular "photo"', () => {
    expect(
      previewText([{ type: 'image_url', image_url: { url: 'https://a' } }]),
    ).toBe('(1 photo)')
  })

  it('mixed content → text wins (images implied by attachments display elsewhere)', () => {
    expect(
      previewText([
        { type: 'text', text: 'hello' },
        { type: 'image_url', image_url: { url: 'https://a' } },
      ]),
    ).toBe('hello')
  })
})

/**
 * Regression coverage for the false soft-timeout banner (#200).
 *
 * The bug: the 120s pending-watchdog set the timeout banner, then a
 * final assistant reply landed (slow turn finishing, or an iOS
 * background→foreground refetch repopulating it) AFTER the watchdog's
 * one-shot suppression snapshot. Nothing re-evaluated, so the banner
 * stayed stuck on screen NEXT TO a complete, successful reply — the
 * exact contradiction in Joe's screenshot. Same class as #146 →
 * #186/#187 → #188/#189.
 *
 * `hasVisibleAssistantReply` is the continuous invariant that fixes
 * it: whenever a finished assistant reply is the last visible
 * message, the timeout banner must NOT be shown.
 */

let _id = 0
function msg(
  role: ChatMessage['role'],
  content: ChatMessage['content'],
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id: `m${_id++}`, role, content, createdAt: 0, ...extra }
}

/**
 * Mirror of the component's render gate (`error && !timeoutBannerSuppressed`):
 * the soft-timeout banner is visible only when its error string is set
 * AND there is no finished assistant reply on screen to contradict it.
 */
function bannerVisible(error: string | null, messages: ChatMessage[]): boolean {
  if (!error) return false
  if (error === TIMEOUT_BANNER_MESSAGE && hasVisibleAssistantReply(messages)) {
    return false
  }
  return true
}

describe('hasVisibleAssistantReply', () => {
  it('empty conversation → false', () => {
    expect(hasVisibleAssistantReply([])).toBe(false)
  })

  it('last message is the user (reply not back yet) → false', () => {
    const messages = [msg('assistant', 'Earlier reply'), msg('user', 'Two eggs')]
    expect(hasVisibleAssistantReply(messages)).toBe(false)
  })

  it('last message is a finished assistant text reply → true', () => {
    const messages = [msg('user', 'Two eggs'), msg('assistant', 'Logged — 156 kcal.')]
    expect(hasVisibleAssistantReply(messages)).toBe(true)
  })

  it('tool ran then a final text reply landed (the screenshot scenario) → true', () => {
    const messages = [
      msg('user', 'Log my lunch photo'),
      msg('assistant', '', { tool_calls: [{ id: 't1', type: 'function', function: { name: 'create_entry', arguments: '{}' } }] }),
      msg('tool', '{"ok":true}', { tool_call_id: 't1' }),
      msg('assistant', 'Logged — 1,135 kcal, 53g protein.'),
    ]
    expect(hasVisibleAssistantReply(messages)).toBe(true)
  })

  it('skips a trailing internal tool row to reach the assistant reply → true', () => {
    const messages = [
      msg('user', 'Log my lunch'),
      msg('assistant', 'Logged — 1,135 kcal.'),
      msg('tool', '{"ok":true}', { tool_call_id: 't1' }),
    ]
    expect(hasVisibleAssistantReply(messages)).toBe(true)
  })

  it('stuck turn: assistant tool-call with no text, no final reply → false', () => {
    const messages = [
      msg('user', 'Log my lunch photo'),
      msg('assistant', '', { tool_calls: [{ id: 't1', type: 'function', function: { name: 'create_entry', arguments: '{}' } }] }),
      msg('tool', '{"ok":true}', { tool_call_id: 't1' }),
    ]
    expect(hasVisibleAssistantReply(messages)).toBe(false)
  })

  it('assistant message with empty/whitespace content → false', () => {
    expect(hasVisibleAssistantReply([msg('user', 'hi'), msg('assistant', '   ')])).toBe(false)
  })

  it('assistant message with non-empty content-parts array → true', () => {
    const messages = [
      msg('user', 'hi'),
      msg('assistant', [{ type: 'text', text: 'Here you go' }]),
    ]
    expect(hasVisibleAssistantReply(messages)).toBe(true)
  })
})

describe('soft-timeout banner suppression (#200)', () => {
  it('THE REGRESSION: watchdog fired AND a final assistant reply arrived → banner NOT visible', () => {
    // Simulate the soft-timeout having fired: the watchdog set its error.
    const error = TIMEOUT_BANNER_MESSAGE
    // ...and then the successful reply lands in the conversation.
    const messages = [
      msg('user', 'Log my lunch photo'),
      msg('assistant', '', { tool_calls: [{ id: 't1', type: 'function', function: { name: 'create_entry', arguments: '{}' } }] }),
      msg('tool', '{"ok":true}', { tool_call_id: 't1' }),
      msg('assistant', 'Logged — 1,135 kcal, 53g protein. Day total: ~2,510 kcal.'),
    ]
    expect(bannerVisible(error, messages)).toBe(false)
  })

  it('watchdog fired and the turn genuinely produced NO reply → banner STILL visible', () => {
    // Per the #200 constraint: do not widen suppression to "never show".
    const error = TIMEOUT_BANNER_MESSAGE
    const messages = [msg('user', 'Log a huge multi-step thing')]
    expect(bannerVisible(error, messages)).toBe(true)
  })

  it('a genuine error banner is never suppressed by a present reply', () => {
    const error = 'AI failed: model 500 (your message was saved)'
    const messages = [msg('user', 'Two eggs'), msg('assistant', 'Logged — 156 kcal.')]
    expect(bannerVisible(error, messages)).toBe(true)
  })

  it('TIMEOUT_BANNER_MESSAGE is the exact copy the watchdog renders', () => {
    // Guards against drift between the watchdog setUiError site and the
    // suppression gate — they MUST share this string or the bug re-opens.
    expect(TIMEOUT_BANNER_MESSAGE).toContain('That took longer than expected')
    expect(TIMEOUT_BANNER_MESSAGE).toContain('Your message went through')
  })
})

/**
 * Regression coverage for the false timeout banner during ACTIVE
 * long-running agentic work (#205/#206).
 *
 * Joe: "if it's performing a long, multi task agentic action, it still
 * kicks a false positive error... but then it resumes the task and the
 * error disappears." The watchdog must stay asleep while the assistant
 * is visibly working (streaming tokens / firing tools), and only fire
 * when the turn is genuinely stuck (silent ≥30s past the 120s floor,
 * no reply on screen).
 */
describe('shouldFireTimeoutWatchdog (#205)', () => {
  // A sent turn with no reply yet — only the optimistic user bubble.
  const SENT: ChatMessage[] = [msg('user', 'do a big multi-step thing for me')]

  it('THE REGRESSION: long agentic run with a tool/token every 10s for 5 min → NEVER fires', () => {
    const start = 0
    let firedEver = false
    for (let now = start; now <= start + 300_000; now += 5_000) {
      // Assistant activity (token streamed / tool fired) lands every ~10s.
      const lastActivityAt = Math.floor(now / 10_000) * 10_000
      if (
        shouldFireTimeoutWatchdog({ now, pendingSince: start, lastActivityAt, messages: SENT })
      ) {
        firedEver = true
        break
      }
    }
    expect(firedEver).toBe(false)
  })

  it('true silence after sending → fires once ≥120s elapsed (and not before)', () => {
    const start = 0
    const lastActivityAt = start // assistant never streamed anything
    // 35s of silence but only 35s elapsed → too early, no banner.
    expect(
      shouldFireTimeoutWatchdog({ now: 35_000, pendingSince: start, lastActivityAt, messages: SENT }),
    ).toBe(false)
    // Just before the 120s floor → still no banner.
    expect(
      shouldFireTimeoutWatchdog({ now: 119_000, pendingSince: start, lastActivityAt, messages: SENT }),
    ).toBe(false)
    // 120s elapsed AND silent the whole time → the genuine-stall warning fires.
    expect(
      shouldFireTimeoutWatchdog({ now: 120_000, pendingSince: start, lastActivityAt, messages: SENT }),
    ).toBe(true)
  })

  it('past 120s but assistant active within the last 30s → does NOT fire', () => {
    // 200s elapsed, last token 10s ago → still clearly working.
    expect(
      shouldFireTimeoutWatchdog({ now: 200_000, pendingSince: 0, lastActivityAt: 190_000, messages: SENT }),
    ).toBe(false)
  })

  it('past 120s and silent 30s+ BUT a reply is on screen → does NOT fire (#200 invariant)', () => {
    const withReply: ChatMessage[] = [msg('user', 'x'), msg('assistant', 'Logged — 156 kcal.')]
    expect(
      shouldFireTimeoutWatchdog({ now: 200_000, pendingSince: 0, lastActivityAt: 0, messages: withReply }),
    ).toBe(false)
  })

  it('silent 30s+ exactly at the boundary fires only past both thresholds', () => {
    // elapsed 120s, silence exactly 30s → fires.
    expect(
      shouldFireTimeoutWatchdog({ now: 120_000, pendingSince: 0, lastActivityAt: 90_000, messages: SENT }),
    ).toBe(true)
    // elapsed 120s, silence 29.9s → assistant counts as active, no fire.
    expect(
      shouldFireTimeoutWatchdog({ now: 120_000, pendingSince: 0, lastActivityAt: 90_100, messages: SENT }),
    ).toBe(false)
  })
})
