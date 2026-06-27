import { describe, it, expect } from 'vitest'
import {
  evaluateEnergyBalance,
  targetNet,
  formatGoal,
  statusLabel,
  dailyBalance,
  averageBalance,
  type DailyEnergy,
  type EnergyGoal,
} from './energy-balance'

const MAINTENANCE: EnergyGoal = { type: 'maintenance', kcal: 0 }
const DEFICIT_500: EnergyGoal = { type: 'deficit', kcal: 500 }
const SURPLUS_250: EnergyGoal = { type: 'surplus', kcal: 250 }

describe('targetNet', () => {
  it('maps each goal type to a signed net target', () => {
    expect(targetNet(MAINTENANCE)).toBe(0)
    expect(targetNet(DEFICIT_500)).toBe(-500)
    expect(targetNet(SURPLUS_250)).toBe(250)
    expect(targetNet({ type: 'custom', kcal: -300 })).toBe(-300)
    // deficit always negative even if the magnitude is stored positive
    expect(targetNet({ type: 'deficit', kcal: -500 })).toBe(-500)
  })
})

describe('evaluateEnergyBalance', () => {
  it('sums active + basal into burned and computes net', () => {
    // Joe's typical day: no wearable, so active ~0, basal carries it.
    const b = evaluateEnergyBalance({ consumed: 1400, active: 0, basal: 1650 }, DEFICIT_500)
    expect(b.burned).toBe(1650)
    expect(b.net).toBe(1400 - 1650) // -250
    expect(b.descriptor).toBe('deficit')
  })

  it('works when active energy is 0 (basal-only day)', () => {
    const b = evaluateEnergyBalance({ consumed: 2000, active: 0, basal: 1800 }, MAINTENANCE)
    expect(b.burned).toBe(1800)
    expect(b.net).toBe(200)
  })

  it('marks a deficit goal on_track when net is at or below target', () => {
    const b = evaluateEnergyBalance({ consumed: 1100, active: 0, basal: 1650 }, DEFICIT_500)
    expect(b.net).toBe(-550) // beyond the -500 target
    expect(b.goalState).toBe('on_track')
    expect(b.tone).toBe('emerald')
  })

  it('marks a deficit goal off_track when eating well over the target', () => {
    const b = evaluateEnergyBalance({ consumed: 2200, active: 0, basal: 1650 }, DEFICIT_500)
    expect(b.net).toBe(550) // way above the -500 target
    expect(b.goalState).toBe('off_track')
    expect(b.tone).toBe('rose')
    expect(b.vsGoal).toBeGreaterThan(0)
  })

  it('treats maintenance as on_track only near zero net', () => {
    expect(evaluateEnergyBalance({ consumed: 1700, active: 0, basal: 1650 }, MAINTENANCE).goalState).toBe('on_track')
    expect(evaluateEnergyBalance({ consumed: 2400, active: 0, basal: 1650 }, MAINTENANCE).goalState).toBe('off_track')
    expect(evaluateEnergyBalance({ consumed: 800, active: 0, basal: 1650 }, MAINTENANCE).goalState).toBe('off_track')
  })

  it('surplus goal wants net at or above the positive target', () => {
    const onTrack = evaluateEnergyBalance({ consumed: 2200, active: 0, basal: 1900 }, SURPLUS_250)
    expect(onTrack.net).toBe(300)
    expect(onTrack.goalState).toBe('on_track')
    const short = evaluateEnergyBalance({ consumed: 1700, active: 0, basal: 1900 }, SURPLUS_250)
    expect(short.net).toBe(-200)
    expect(short.goalState).toBe('off_track')
  })

  it('classifies net sign into a descriptor with a small balanced band', () => {
    expect(evaluateEnergyBalance({ consumed: 1700, active: 0, basal: 1690 }, MAINTENANCE).descriptor).toBe('balanced')
    expect(evaluateEnergyBalance({ consumed: 2000, active: 0, basal: 1500 }, MAINTENANCE).descriptor).toBe('surplus')
    expect(evaluateEnergyBalance({ consumed: 1000, active: 0, basal: 1500 }, MAINTENANCE).descriptor).toBe('deficit')
  })

  it('includes active energy in burned when a wearable contributes', () => {
    const b = evaluateEnergyBalance({ consumed: 2000, active: 600, basal: 1650 }, DEFICIT_500)
    expect(b.burned).toBe(2250)
    expect(b.net).toBe(-250)
  })
})

describe('formatGoal', () => {
  it('renders readable goal labels', () => {
    expect(formatGoal(MAINTENANCE)).toBe('Maintenance')
    expect(formatGoal(DEFICIT_500)).toBe('500 kcal deficit')
    expect(formatGoal(SURPLUS_250)).toBe('250 kcal surplus')
    expect(formatGoal({ type: 'custom', kcal: -300 })).toBe('Custom (-300 net)')
    expect(formatGoal({ type: 'custom', kcal: 200 })).toBe('Custom (+200 net)')
  })
})

describe('dailyBalance', () => {
  it('returns null when a day has no energy data', () => {
    expect(dailyBalance({ day: '2026-06-20', consumed: 1500, active: null, basal: null }, MAINTENANCE)).toBeNull()
  })
  it('computes a balance when energy is present (active 0 ok)', () => {
    const b = dailyBalance({ day: '2026-06-20', consumed: 1500, active: 0, basal: 1700 }, DEFICIT_500)
    expect(b?.net).toBe(-200)
  })
})

describe('averageBalance', () => {
  const day = (consumed: number, active: number | null, basal: number | null, d = '2026-06-01'): DailyEnergy => ({
    day: d,
    consumed,
    active,
    basal,
  })

  it('returns all-null with zero counts for an empty window', () => {
    const a = averageBalance([], [], DEFICIT_500)
    expect(a).toMatchObject({ windowDays: 0, loggedDays: 0, energyDays: 0, netDays: 0, avgConsumed: null, avgBurned: null, avgNet: null, tone: null })
  })

  it('averages a single complete day to that day', () => {
    const a = averageBalance([day(1400, 0, 1650)], [], DEFICIT_500)
    expect(a.avgConsumed).toBe(1400)
    expect(a.avgBurned).toBe(1650)
    expect(a.avgNet).toBe(-250)
    expect(a.netDays).toBe(1)
  })

  it('excludes energy-less days from burned/net but keeps them for consumed', () => {
    const days = [
      day(1400, 0, 1600), // complete
      day(1800, null, null), // logged, no energy (sync gap)
      day(1200, 0, 1700), // complete
    ]
    const a = averageBalance(days, [], DEFICIT_500)
    expect(a.windowDays).toBe(3)
    expect(a.loggedDays).toBe(3)
    expect(a.energyDays).toBe(2)
    expect(a.netDays).toBe(2)
    expect(a.avgConsumed).toBe(Math.round((1400 + 1800 + 1200) / 3))
    expect(a.avgBurned).toBe(Math.round((1600 + 1700) / 2))
    // net only over the two complete days: (1400-1600 + 1200-1700)/2 = (-200 + -500)/2
    expect(a.avgNet).toBe(-350)
  })

  it('does not zero-pad unlogged days into the consumed average', () => {
    const days = [day(0, 0, 1650), day(2000, 0, 1650)]
    const a = averageBalance(days, [], MAINTENANCE)
    expect(a.loggedDays).toBe(1)
    expect(a.avgConsumed).toBe(2000) // only the logged day
    expect(a.netDays).toBe(1) // only the logged+energy day
  })

  it('computes weight delta across the window (last − first)', () => {
    const a = averageBalance([day(1500, 0, 1650)], [83.4, 83.0, 82.6], DEFICIT_500)
    expect(a.weightDeltaKg).toBeCloseTo(-0.8, 5)
  })

  it('tones the average against the goal', () => {
    const onTrack = averageBalance([day(1100, 0, 1650)], [], DEFICIT_500)
    expect(onTrack.tone).toBe('emerald')
    const over = averageBalance([day(2300, 0, 1650)], [], DEFICIT_500)
    expect(over.tone).toBe('rose')
  })
})

describe('statusLabel', () => {
  it('uses maintenance-specific wording', () => {
    const over = evaluateEnergyBalance({ consumed: 2600, active: 0, basal: 1650 }, MAINTENANCE)
    expect(statusLabel(over, MAINTENANCE)).toBe('Over maintenance')
  })
  it('uses goal-relative wording for deficit', () => {
    const onTrack = evaluateEnergyBalance({ consumed: 1100, active: 0, basal: 1650 }, DEFICIT_500)
    expect(statusLabel(onTrack, DEFICIT_500)).toBe('On track')
    const over = evaluateEnergyBalance({ consumed: 2200, active: 0, basal: 1650 }, DEFICIT_500)
    expect(statusLabel(over, DEFICIT_500)).toBe('Over goal')
  })
})
