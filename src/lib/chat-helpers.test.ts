import { describe, it, expect } from 'vitest'
import { previewText, shouldShowDivider, formatDivider, SAME_BUCKET_MS } from './chat-helpers'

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
