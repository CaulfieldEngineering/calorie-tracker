import { describe, it, expect } from 'vitest'
import {
  evaluateEnergyBalance,
  targetNet,
  formatGoal,
  statusLabel,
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
