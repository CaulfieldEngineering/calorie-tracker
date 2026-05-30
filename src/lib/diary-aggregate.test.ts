import { describe, it, expect } from 'vitest'
import { aggregateByLocalDay } from './diary-aggregate'
import type { FoodEntry } from './types'

/**
 * Coverage for the Diary range + reports daily-rollup util (#129).
 *
 * Anchor concerns:
 *  - empty days still emit a row (Joe wants "no entries" rows
 *    visible in week/month views)
 *  - the local-date bucketing respects the user's offset, not UTC,
 *    so an entry stored as 03:00 UTC on day N+1 maps to day N in
 *    a UTC-7 timezone
 *  - average kcal divides by daysWithEntries (NOT totalDays), so a
 *    week with 3 missed days doesn't pull the average down to 0
 *  - deficit is targetKcal - calories per day, summed across the
 *    whole window (including empty days = full target deficit)
 */

const OFFSET_UTC = 0
const OFFSET_PT = -480 // UTC-8 (PST)

function entry(overrides: Partial<FoodEntry> & { DateTime: string; Calories: number }): FoodEntry {
  // Spread overrides FIRST, then apply non-overridable defaults so
  // the required DateTime/Calories args land cleanly without the
  // spread clobbering them.
  return {
    Title: 'Test',
    Meal: 'Lunch',
    Description: '',
    Protein_g: 0,
    Carbs_g: 0,
    Fat_g: 0,
    AI_Confidence: 'medium',
    ...overrides,
  }
}

describe('aggregateByLocalDay (#129)', () => {
  it('emits one row per day even when empty', () => {
    const out = aggregateByLocalDay([], OFFSET_UTC, { from: '2026-05-25', to: '2026-05-31' }, 2000)
    expect(out.days.length).toBe(7)
    expect(out.days.map((d) => d.date)).toEqual([
      '2026-05-25', '2026-05-26', '2026-05-27',
      '2026-05-28', '2026-05-29', '2026-05-30',
      '2026-05-31',
    ])
    for (const d of out.days) expect(d.count).toBe(0)
  })

  it('buckets entries by local date in UTC zero-offset', () => {
    const out = aggregateByLocalDay(
      [
        entry({ DateTime: '2026-05-27 12:00:00+00:00', Calories: 500 }),
        entry({ DateTime: '2026-05-27 20:00:00+00:00', Calories: 700, Protein_g: 30 }),
        entry({ DateTime: '2026-05-29 09:00:00+00:00', Calories: 300, Carbs_g: 40, Fat_g: 10 }),
      ],
      OFFSET_UTC,
      { from: '2026-05-26', to: '2026-05-30' },
      2000,
    )
    expect(out.totalDays).toBe(5)
    expect(out.daysWithEntries).toBe(2)
    expect(out.totalCalories).toBe(1500)
    expect(out.totalProtein).toBe(30)
    expect(out.totalCarbs).toBe(40)
    expect(out.totalFat).toBe(10)
    const may27 = out.days.find((d) => d.date === '2026-05-27')!
    expect(may27.count).toBe(2)
    expect(may27.calories).toBe(1200)
  })

  it('respects offsetMinutes — a 03:00 UTC entry maps to prior day in PT', () => {
    // 03:00 UTC on 2026-05-28 is 19:00 PT on 2026-05-27.
    const out = aggregateByLocalDay(
      [entry({ DateTime: '2026-05-28 03:00:00+00:00', Calories: 500 })],
      OFFSET_PT,
      { from: '2026-05-26', to: '2026-05-30' },
      2000,
    )
    const may27 = out.days.find((d) => d.date === '2026-05-27')!
    const may28 = out.days.find((d) => d.date === '2026-05-28')!
    expect(may27.calories).toBe(500)
    expect(may28.calories).toBe(0)
  })

  it('average uses daysWithEntries, not totalDays', () => {
    // 1 logged day at 1500 kcal, 6 empty days. Mean should be 1500,
    // not 1500 / 7 (≈214) — empty days shouldn't drag the average.
    const out = aggregateByLocalDay(
      [entry({ DateTime: '2026-05-28 12:00:00+00:00', Calories: 1500 })],
      OFFSET_UTC,
      { from: '2026-05-25', to: '2026-05-31' },
      2000,
    )
    expect(out.daysWithEntries).toBe(1)
    expect(out.avgCalories).toBe(1500)
  })

  it('avgCalories is 0 when no day has entries (no division by zero)', () => {
    const out = aggregateByLocalDay([], OFFSET_UTC, { from: '2026-05-28', to: '2026-05-28' }, 2000)
    expect(out.daysWithEntries).toBe(0)
    expect(out.avgCalories).toBe(0)
    expect(Number.isFinite(out.avgCalories)).toBe(true)
  })

  it('deficit is targetKcal - calories per day; sums across whole window incl. empty days', () => {
    // 7-day window, target 2000:
    //  Mon 1700 → deficit +300
    //  Tue empty → deficit +2000
    //  Wed 2400 → deficit -400 (surplus)
    //  Thu empty → +2000
    //  Fri empty → +2000
    //  Sat empty → +2000
    //  Sun empty → +2000
    //  sum = 9900
    const out = aggregateByLocalDay(
      [
        entry({ DateTime: '2026-05-25 12:00:00+00:00', Calories: 1700 }), // Mon
        entry({ DateTime: '2026-05-27 12:00:00+00:00', Calories: 2400 }), // Wed
      ],
      OFFSET_UTC,
      { from: '2026-05-25', to: '2026-05-31' },
      2000,
    )
    const mon = out.days.find((d) => d.date === '2026-05-25')!
    const wed = out.days.find((d) => d.date === '2026-05-27')!
    const tue = out.days.find((d) => d.date === '2026-05-26')!
    expect(mon.deficit).toBe(300)
    expect(wed.deficit).toBe(-400)
    expect(tue.deficit).toBe(2000)
    expect(out.totalDeficit).toBe(300 + 2000 + -400 + 2000 + 2000 + 2000 + 2000)
  })

  it('ignores entries outside the window', () => {
    const out = aggregateByLocalDay(
      [
        entry({ DateTime: '2026-05-01 12:00:00+00:00', Calories: 999 }), // before
        entry({ DateTime: '2026-06-01 12:00:00+00:00', Calories: 888 }), // after
        entry({ DateTime: '2026-05-27 12:00:00+00:00', Calories: 500 }), // in
      ],
      OFFSET_UTC,
      { from: '2026-05-26', to: '2026-05-28' },
      2000,
    )
    expect(out.totalCalories).toBe(500)
    expect(out.daysWithEntries).toBe(1)
  })
})
