import { expect, it } from 'vitest'
import { weightTrend } from './weight-trend'

const day = (n: number) => new Date(Date.UTC(2027, 0, n)).toISOString().slice(0, 10)
it('barely moves for one odd day, and follows a real change', () => {
  const odd = weightTrend([1, 2, 3, 4, 5].map((n) => ({ day: day(n), lbs: n === 4 ? 205 : 200 })))
  expect(Math.max(...odd.map((p) => p.trend))).toBeLessThan(200.8)
  const down = weightTrend(Array.from({ length: 40 }, (_, n) => ({ day: day(n + 1), lbs: n < 10 ? 200 : 195 })))
  expect(down.at(-1)!.trend).toBeCloseTo(195, 0)
})
it('takes two readings of a day as one, in any order, and trusts a reading after a long gap', () => {
  const t = weightTrend([{ day: day(30), lbs: 190 }, { day: day(1), lbs: 200 }, { day: day(1), lbs: 202 }])
  expect(t.map((p) => p.lbs)).toEqual([201, 190])
  expect(t[1].trend).toBeLessThan(190.5)
})
