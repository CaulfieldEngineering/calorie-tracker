import { describe, it, expect } from 'vitest'
import { parseClientNow } from './time'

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
