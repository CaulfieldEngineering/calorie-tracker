import { describe, it, expect } from 'vitest'
import { health, WRITE_METRICS, READ_METRICS } from './index'

/**
 * Web / mock-mode behaviour. In the test env Capacitor.isNativePlatform() is
 * false, so every method must take the no-op path and never throw — this is
 * what keeps the browser build alive when HealthKit isn't present.
 */
describe('health wrapper (web / non-native)', () => {
  it('reports unavailable off-device', async () => {
    expect(await health.isAvailable()).toBe(false)
  })

  it('requestAuthorization resolves not-granted instead of throwing', async () => {
    expect(await health.requestAuthorization()).toEqual({ granted: false })
  })

  it('getWriteStatus returns notDetermined for every write metric', async () => {
    const status = await health.getWriteStatus()
    expect(Object.keys(status).sort()).toEqual([...WRITE_METRICS].sort())
    for (const m of WRITE_METRICS) expect(status[m]).toBe('notDetermined')
  })

  it('writeNutrition no-ops to written:0', async () => {
    expect(await health.writeNutrition([])).toEqual({ written: 0 })
    expect(
      await health.writeNutrition([
        { id: '1', date: new Date().toISOString(), calories: 500, protein: 30, carbs: 50, fat: 20 },
      ]),
    ).toEqual({ written: 0 })
  })

  it('reads return empty collections', async () => {
    expect(await health.readWeight(new Date('2026-06-01'))).toEqual([])
    expect(await health.readEnergy(new Date('2026-06-01'))).toEqual({ active: [], basal: [] })
  })

  it('exposes the expected fixed metric sets', () => {
    expect(WRITE_METRICS).toEqual(['dietaryEnergy', 'protein', 'carbs', 'fat'])
    expect(READ_METRICS).toEqual(['weight', 'activeEnergy', 'basalEnergy'])
  })

  it('converts kg to lb', () => {
    expect(health.kgToLb(100)).toBeCloseTo(220.462, 2)
  })
})
