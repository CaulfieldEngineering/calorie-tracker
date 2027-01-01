/** Weight, smoothed: one value a day, each day pulling the line a little towards it, more after a gap. Pure. */
export interface TrendPoint { day: string; lbs: number; trend: number }
const DAYS = 7 // how many days back the line leans on
export function weightTrend(readings: { day: string; lbs: number }[]): TrendPoint[] {
  const by = new Map<string, number[]>()
  for (const r of readings) by.set(r.day, [...(by.get(r.day) ?? []), r.lbs])
  let last: TrendPoint | undefined
  return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([day, l]) => {
    const lbs = l.reduce((a, b) => a + b, 0) / l.length
    const gap = last ? (Date.parse(day) - Date.parse(last.day)) / 864e5 : 0
    last = { day, lbs, trend: last ? last.trend + (lbs - last.trend) * (1 - Math.exp(-gap / DAYS)) : lbs }
    return last
  })
}
