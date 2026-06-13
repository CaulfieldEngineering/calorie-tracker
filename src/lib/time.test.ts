import { describe, it, expect } from 'vitest'
import { localDayToUtcRange, parseClientNow } from './time'

/**
 * Coverage for the clientNow ISO parser (#152).
 *
 * Anchor concern: a malformed timezone suffix must NEVER produce a
 * NaN offsetMinutes — every downstream consumer (diary windowing,
 * entryLocalDate, the AI's today-context) does arithmetic on it, and
 * NaN silently corrupts every derived date. Malformed inputs fall
 * back to offset 0 (UTC) instead.
 */
describe('parseClientNow (#152)', () => {
  it('parses a full local-with-offset ISO', () => {
    const r = parseClientNow('2026-05-07T01:58:00-04:00')
    expect(r).toEqual({ localDate: '2026-05-07', localTime: '01:58', offsetMinutes: -240 })
  })

  it('parses a positive offset without a colon', () => {
    const r = parseClientNow('2026-05-07T12:30:00+0530')
    expect(r).toEqual({ localDate: '2026-05-07', localTime: '12:30', offsetMinutes: 330 })
  })

  it('treats Z as offset 0', () => {
    expect(parseClientNow('2026-05-07T12:00:00Z')?.offsetMinutes).toBe(0)
  })

  it('treats a missing offset as 0', () => {
    expect(parseClientNow('2026-05-07T12:00:00')?.offsetMinutes).toBe(0)
  })

  it('falls back to offset 0 (never NaN) on a malformed "+04" suffix', () => {
    const r = parseClientNow('2026-05-07T12:00:00+04')
    expect(r).not.toBeNull()
    expect(r?.offsetMinutes).toBe(0)
    expect(Number.isNaN(r?.offsetMinutes)).toBe(false)
    expect(r?.localDate).toBe('2026-05-07')
  })

  it('returns null for undefined / non-ISO input', () => {
    expect(parseClientNow(undefined)).toBeNull()
    expect(parseClientNow('not a date')).toBeNull()
  })
})

describe('localDayToUtcRange (#131b)', () => {
  // The Joe pot-roast case sits at the heart of these tests: row was
  // stored 2026-06-13T00:57Z — i.e. local 20:57 EDT June 12 — and was
  // being filtered out of the June 12 Diary view because the old
  // ±1-day-widened UTC range cut off at midnight on the upper bound.
  // The new helper builds an exact UTC instant range that covers a
  // full local day in the user's TZ.

  it('EDT day view (offset -240): June 12 → 04:00Z June 12 → 03:59:59.999Z June 13', () => {
    const r = localDayToUtcRange('2026-06-12', '2026-06-12', -240)
    expect(r.gte).toBe('2026-06-12T04:00:00.000Z')
    expect(r.lte).toBe('2026-06-13T03:59:59.999Z')
  })

  it('the pot-roast instant (2026-06-13T00:57Z) IS inside the EDT June 12 range', () => {
    // The empirical regression the helper is designed to fix.
    const r = localDayToUtcRange('2026-06-12', '2026-06-12', -240)
    const potRoastMs = Date.parse('2026-06-13T00:57:00+00:00')
    expect(potRoastMs >= Date.parse(r.gte)).toBe(true)
    expect(potRoastMs <= Date.parse(r.lte)).toBe(true)
  })

  it('UTC day view (offset 0): June 12 → 00:00Z → 23:59:59.999Z', () => {
    const r = localDayToUtcRange('2026-06-12', '2026-06-12', 0)
    expect(r.gte).toBe('2026-06-12T00:00:00.000Z')
    expect(r.lte).toBe('2026-06-12T23:59:59.999Z')
  })

  it('east-of-UTC offset (IST, +330) shifts boundaries earlier in UTC', () => {
    // India is 5h30m AHEAD of UTC, so local June 12 starts at June 11
    // 18:30 UTC and ends at June 12 18:29:59.999 UTC.
    const r = localDayToUtcRange('2026-06-12', '2026-06-12', 330)
    expect(r.gte).toBe('2026-06-11T18:30:00.000Z')
    expect(r.lte).toBe('2026-06-12T18:29:59.999Z')
  })

  it('week range (7 days) covers the full local span', () => {
    const r = localDayToUtcRange('2026-06-06', '2026-06-12', -240)
    expect(r.gte).toBe('2026-06-06T04:00:00.000Z')
    expect(r.lte).toBe('2026-06-13T03:59:59.999Z')
  })

  it('pacific (PDT, -420) — June 12 covers 07:00Z June 12 → 06:59:59.999Z June 13', () => {
    // June California is on PDT, not PST. The helper takes whatever
    // offset the client computed (-420 for PDT, -480 for PST) and
    // applies it literally — DST math lives on the client.
    const r = localDayToUtcRange('2026-06-12', '2026-06-12', -420)
    expect(r.gte).toBe('2026-06-12T07:00:00.000Z')
    expect(r.lte).toBe('2026-06-13T06:59:59.999Z')
  })

  it('PST in winter (-480) shifts by exactly 8 hours', () => {
    const r = localDayToUtcRange('2026-01-15', '2026-01-15', -480)
    expect(r.gte).toBe('2026-01-15T08:00:00.000Z')
    expect(r.lte).toBe('2026-01-16T07:59:59.999Z')
  })
})
