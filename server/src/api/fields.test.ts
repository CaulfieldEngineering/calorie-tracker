import { describe, expect, it } from 'vitest'
import { normalizeDateTime, saveEntryFieldErrors } from './fields'

describe('normalizeDateTime (#131 audit)', () => {
  // The whole point of normalizeDateTime is to take whatever the AI
  // proposes + the client's local clock and produce a real UTC
  // instant. Coverage that locks in the no-TZ-marker path so a future
  // refactor doesn't accidentally re-stamp naive timestamps as UTC.

  it('naive timestamp + EDT clientNow → UTC instant 4 hours later', () => {
    // the user in EDT (UTC-04:00). AI proposes "2026-06-12 20:57:00" as
    // the wall-clock time when the user said "I had dinner at 9".
    // Expected: stored as 2026-06-13 00:57:00 UTC.
    const out = normalizeDateTime('2026-06-12 20:57:00', '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-13T00:57:00+00:00')
  })

  it('naive timestamp + UTC clientNow → unchanged (no shift)', () => {
    const out = normalizeDateTime('2026-06-12 14:30:00', '2026-06-12T14:30:00Z')
    expect(out).toBe('2026-06-12T14:30:00+00:00')
  })

  it('explicit Z suffix is respected verbatim (no double-shift)', () => {
    const out = normalizeDateTime('2026-06-13T00:57:00Z', '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-13T00:57:00+00:00')
  })

  it('explicit ±HH:MM offset is respected verbatim', () => {
    // 2026-06-12T20:57-04:00 = 2026-06-13T00:57Z
    const out = normalizeDateTime('2026-06-12T20:57:00-04:00', '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-13T00:57:00+00:00')
  })

  it('date-only input pads to midnight local then converts to UTC', () => {
    // EDT midnight = UTC 04:00 the same calendar day.
    const out = normalizeDateTime('2026-06-12', '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-12T04:00:00+00:00')
  })

  it('falls back to clientNow when no datetime supplied', () => {
    // clientNow is local-with-offset; the function should parse it
    // as an instant and emit UTC. 2026-06-12T20:58-04:00 = 00:58Z
    const out = normalizeDateTime(undefined, '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-13T00:58:00+00:00')
  })

  it('handles westward-most case (PST, UTC-08:00)', () => {
    // Naive "2026-06-12 23:30:00" PST → 2026-06-13 07:30 UTC
    const out = normalizeDateTime('2026-06-12 23:30:00', '2026-06-12T23:30:00-08:00')
    expect(out).toBe('2026-06-13T07:30:00+00:00')
  })
})

describe('saveEntryFieldErrors — required-field validation', () => {
  const good = { meal: 'Lunch', calories: 500, protein_g: 20, carbs_g: 40, fat_g: 15 }

  it('accepts a complete entry', () => {
    expect(saveEntryFieldErrors(good)).toEqual([])
  })

  it('accepts a skipped-meal entry (all-zero macros are valid)', () => {
    expect(
      saveEntryFieldErrors({ meal: 'Breakfast', calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }),
    ).toEqual([])
  })

  it('flags the null-macro corruption (only title/description survived)', () => {
    expect(saveEntryFieldErrors({ title: 'X', description: 'Y' }).sort()).toEqual(
      ['calories', 'carbs_g', 'fat_g', 'meal', 'protein_g'].sort(),
    )
  })

  it('rejects an invalid meal enum', () => {
    expect(saveEntryFieldErrors({ ...good, meal: 'Brunch' })).toContain('meal')
  })

  it('rejects non-numeric / NaN macros', () => {
    expect(saveEntryFieldErrors({ ...good, calories: '660' })).toContain('calories')
    expect(saveEntryFieldErrors({ ...good, fat_g: NaN })).toContain('fat_g')
  })
})

/**
 * FoodEntries.DateTime is real UTC, so rendering it with toISOString() printed
 * the UTC wall clock into a block captioned "Today's entries": the user's 08:00 EDT
 * breakfast showed as 12:00 and his 20:00 dinner as 00:00 — the NEXT day's
 * clock. Meal-of-day reasoning, duplicate detection, and the CLEANUP rule
 * (which flags entries stamped after the current local time as AI-invented)
 * all ran on those wrong numbers.
 */
