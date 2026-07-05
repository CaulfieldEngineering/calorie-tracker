import { describe, it, expect } from 'vitest'
import {
  ambientActiveKcal,
  contributingActiveKcal,
  ignoredActiveKcal,
  type Workout,
  type WorkoutDay,
} from './workouts'

const run: Workout = {
  id: 'run',
  startAt: '2026-07-05T07:23:00',
  endAt: '2026-07-05T07:55:00',
  activityName: 'Running',
  durationMin: 32,
  activeKcal: 245,
}
const strength: Workout = {
  id: 'str',
  startAt: '2026-07-05T12:15:00',
  endAt: '2026-07-05T13:00:00',
  activityName: 'Traditional Strength Training',
  durationMin: 45,
  activeKcal: 180,
}
const day: WorkoutDay = { workouts: [run, strength], totalActive: 505 } // 245 + 180 + 80 ambient

describe('ambientActiveKcal', () => {
  it('is total minus every workout', () => {
    expect(ambientActiveKcal(day)).toBe(80)
  })
  it('floors at 0 when workouts exceed the reported total', () => {
    expect(ambientActiveKcal({ workouts: [run], totalActive: 200 })).toBe(0)
  })
  it('is the whole total when there are no workouts', () => {
    expect(ambientActiveKcal({ workouts: [], totalActive: 120 })).toBe(120)
  })
})

describe('ignoredActiveKcal', () => {
  it('sums only the ignored workouts', () => {
    expect(ignoredActiveKcal(day.workouts, new Set(['run']))).toBe(245)
    expect(ignoredActiveKcal(day.workouts, new Set(['run', 'str']))).toBe(425)
    expect(ignoredActiveKcal(day.workouts, new Set())).toBe(0)
  })
})

describe('contributingActiveKcal', () => {
  it('equals total when nothing is ignored', () => {
    expect(contributingActiveKcal(day, new Set())).toBe(505)
  })
  it('drops by the ignored workout when one is ignored', () => {
    expect(contributingActiveKcal(day, new Set(['run']))).toBe(260) // 505 − 245
  })
  it('leaves only ambient when all workouts are ignored', () => {
    expect(contributingActiveKcal(day, new Set(['run', 'str']))).toBe(80)
  })
  it('floors at 0', () => {
    expect(contributingActiveKcal({ workouts: [run], totalActive: 100 }, new Set(['run']))).toBe(0)
  })
})
