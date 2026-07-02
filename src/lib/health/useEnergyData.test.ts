import { describe, it, expect } from 'vitest'
import { buildDailyEnergy, type DayMacros } from './useEnergyData'
import { averageBalance, type EnergyGoal } from './energy-balance'

/**
 * Covers the day-assembly logic behind the Diary card. The key behaviour: with
 * a complete profile, basal comes from the BMR estimate and Out is always
 * populated — even with Apple Health disconnected (the bug this fix targets).
 */

const MAINTENANCE: EnergyGoal = { type: 'maintenance', kcal: 0 }
const macros = (consumed: number): DayMacros => ({ consumed, protein: 0, carbs: 0, fat: 0 })

describe('buildDailyEnergy', () => {
  const days = ['2026-07-01', '2026-07-02', '2026-07-03']
  const macrosByDay = new Map<string, DayMacros>([
    ['2026-07-01', macros(2000)],
    ['2026-07-02', macros(1800)],
    // 2026-07-03 intentionally unlogged
  ])

  it('profile complete + Health disconnected: basal = BMR, active = 0, Out populated', () => {
    const built = buildDailyEnergy({
      days,
      macrosByDay,
      activeByDay: new Map(),
      bmr: 1700,
      healthReady: false,
    })
    expect(built.every((d) => d.basal === 1700 && d.active === 0)).toBe(true)
    const avg = averageBalance(built, [], MAINTENANCE)
    // The core fix: Out is no longer null for a no-wearable user.
    expect(avg.avgBurned).toBe(1700)
    expect(avg.hasActive).toBe(false)
  })

  it('profile incomplete (bmr null): every day carries null energy → Out blank', () => {
    const built = buildDailyEnergy({
      days,
      macrosByDay,
      activeByDay: new Map(),
      bmr: null,
      healthReady: true,
    })
    expect(built.every((d) => d.basal === null && d.active === null)).toBe(true)
    expect(averageBalance(built, [], MAINTENANCE).avgBurned).toBeNull()
  })

  it('Health connected with active energy: Out = BMR + active, 0 on days without a reading', () => {
    const activeByDay = new Map<string, number>([
      ['2026-07-01', 300],
      ['2026-07-02', 500],
    ])
    const built = buildDailyEnergy({ days, macrosByDay, activeByDay, bmr: 1700, healthReady: true })
    expect(built[0]).toMatchObject({ basal: 1700, active: 300 })
    expect(built[1]).toMatchObject({ basal: 1700, active: 500 })
    expect(built[2]).toMatchObject({ basal: 1700, active: 0 })
    expect(averageBalance(built, [], MAINTENANCE).hasActive).toBe(true)
  })

  it('carries diary consumed through, zero-filling unlogged days', () => {
    const built = buildDailyEnergy({
      days,
      macrosByDay,
      activeByDay: new Map(),
      bmr: 1700,
      healthReady: false,
    })
    expect(built[0].consumed).toBe(2000)
    expect(built[2].consumed).toBe(0)
  })
})
