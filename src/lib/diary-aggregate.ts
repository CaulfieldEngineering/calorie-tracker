/**
 * Per-day rollup utility for Diary range views (devnote #129) and
 * the upcoming weekly/monthly reports (devnote #125).
 *
 * Both surfaces need the same shape: bucket entries by their LOCAL
 * date (not UTC — see entryLocalDate in time.ts), tally totals,
 * compare against the user's daily kcal target, and emit a flat
 * list of DayRollup rows plus period-level aggregates.
 *
 * Keeping this here (one source of truth) prevents the Reports
 * implementation from re-deriving the same buckets and drifting
 * out of sync with Diary's display.
 */

import type { FoodEntry } from './types'
import { entryLocalDate, shiftDateString } from './time'

export interface DayRollup {
  /** YYYY-MM-DD in the user's local time zone. */
  date: string
  /** Number of FoodEntry rows on this day. Zero for empty days. */
  count: number
  calories: number
  protein: number
  carbs: number
  fat: number
  /**
   * targetKcal - calories. Positive = under target (deficit),
   * negative = over target (surplus), zero = exactly hit. Always
   * computed against the SAME target across the period; per-day
   * target overrides are not modelled yet (the #125 roadmap notes
   * weekly_rate_goal_kg lands per-user, not per-day, anyway).
   */
  deficit: number
}

export interface PeriodRollup {
  /** Ordered ascending by date — caller can `.toReversed()` for
   *  newest-first display. */
  days: DayRollup[]
  daysWithEntries: number
  totalDays: number
  /** Sum across every day in the window — includes empty days
   *  (they contribute 0). */
  totalCalories: number
  totalProtein: number
  totalCarbs: number
  totalFat: number
  /**
   * Mean across days that have AT LEAST ONE entry. Excludes empty
   * days deliberately — a "missed" day shouldn't drag the average
   * down to zero when the question the user actually has is "on
   * the days I logged, what was my average intake?".
   *
   * If no days have entries, returns 0.
   */
  avgCalories: number
  avgProtein: number
  avgCarbs: number
  avgFat: number
  /** Sum of per-day deficits across the entire window — includes
   *  empty days, where the deficit equals the full daily target
   *  (logging nothing is the maximum possible deficit). */
  totalDeficit: number
}

function emptyDay(date: string): DayRollup {
  return { date, count: 0, calories: 0, protein: 0, carbs: 0, fat: 0, deficit: 0 }
}

/**
 * Walk every local-date string from `from` through `to` (inclusive)
 * and emit one row per day, regardless of whether any entries
 * landed on that day. Hard-caps at 366 iterations so a malformed
 * window can't lock the renderer.
 */
function enumerateDateRange(from: string, to: string): string[] {
  const out: string[] = []
  let cursor = from
  for (let i = 0; i < 366; i++) {
    out.push(cursor)
    if (cursor === to) break
    cursor = shiftDateString(cursor, 1)
  }
  return out
}

/**
 * Build a PeriodRollup for the local-date window `[bounds.from, bounds.to]`
 * inclusive. Entries outside the window are ignored (the caller usually
 * pre-filters via `visibleEntries`, but the bucket lookup also guards).
 *
 * `dailyKcalTarget` is the per-day calorie goal — applied uniformly
 * to every day in the window for the deficit calculation.
 */
export function aggregateByLocalDay(
  entries: FoodEntry[],
  offsetMinutes: number,
  bounds: { from: string; to: string },
  dailyKcalTarget: number,
): PeriodRollup {
  const dates = enumerateDateRange(bounds.from, bounds.to)
  const days: DayRollup[] = dates.map(emptyDay)
  const byDate = new Map<string, DayRollup>()
  for (const d of days) byDate.set(d.date, d)

  for (const e of entries) {
    const local = entryLocalDate(e.DateTime, offsetMinutes)
    const day = byDate.get(local)
    if (!day) continue
    day.count += 1
    day.calories += e.Calories ?? 0
    day.protein += e.Protein_g ?? 0
    day.carbs += e.Carbs_g ?? 0
    day.fat += e.Fat_g ?? 0
  }

  // Per-day deficit relative to target.
  for (const d of days) d.deficit = dailyKcalTarget - d.calories

  const daysWithEntries = days.reduce((n, d) => n + (d.count > 0 ? 1 : 0), 0)
  const totalCalories = days.reduce((a, d) => a + d.calories, 0)
  const totalProtein = days.reduce((a, d) => a + d.protein, 0)
  const totalCarbs = days.reduce((a, d) => a + d.carbs, 0)
  const totalFat = days.reduce((a, d) => a + d.fat, 0)
  const totalDeficit = days.reduce((a, d) => a + d.deficit, 0)

  return {
    days,
    daysWithEntries,
    totalDays: days.length,
    totalCalories,
    totalProtein,
    totalCarbs,
    totalFat,
    avgCalories: daysWithEntries ? totalCalories / daysWithEntries : 0,
    avgProtein: daysWithEntries ? totalProtein / daysWithEntries : 0,
    avgCarbs: daysWithEntries ? totalCarbs / daysWithEntries : 0,
    avgFat: daysWithEntries ? totalFat / daysWithEntries : 0,
    totalDeficit,
  }
}
