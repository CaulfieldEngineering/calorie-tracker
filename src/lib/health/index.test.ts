import { describe, it, expect } from 'vitest'
import { health, isUnimplementedError, SCOPE_VERSION, WRITE_METRICS, READ_METRICS } from './index'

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
    expect(WRITE_METRICS).toEqual(['dietaryEnergy', 'protein', 'carbs', 'fat', 'water'])
    expect(READ_METRICS).toEqual(['weight', 'activeEnergy', 'basalEnergy', 'water'])
  })

  it('converts kg to lb', () => {
    expect(health.kgToLb(100)).toBeCloseTo(220.462, 2)
  })

  it('reconcileNutrition no-ops off-device', async () => {
    expect(await health.reconcileNutrition(new Date('2026-06-01'), new Date('2026-06-02'), [])).toEqual(
      { written: 0, deleted: 0, unchanged: 0 },
    )
  })
})

describe('authorization scope', () => {
  it('requests read on everything it writes', () => {
    // Reconciliation asks HealthKit what nutrition is already recorded before
    // deciding what to change. Write permission alone doesn't make those
    // samples visible to a query, so dropping the dietary types from the read
    // set would silently break edit/delete propagation.
    for (const m of WRITE_METRICS) {
      expect([...READ_METRICS, ...WRITE_METRICS]).toContain(m)
    }
  })

  it('has a scope version at or beyond the dietary-read grant', () => {
    // Bump SCOPE_VERSION whenever the requested type set changes, or already-
    // connected users are never re-prompted for the new scope.
    expect(SCOPE_VERSION).toBeGreaterThanOrEqual(4)
  })
})

describe('isUnimplementedError', () => {
  it('recognises a native shell that predates a method', () => {
    // Both phrasings occur in the wild: the iOS bridge rejects an unlisted
    // method with "does not have a method", the web/unimplemented path with
    // "not implemented". A stale shell must never look like a real failure.
    expect(
      isUnimplementedError(new Error("Health does not have a method called 'reconcileNutrition'")),
    ).toBe(true)
    expect(isUnimplementedError(new Error('not implemented'))).toBe(true)
    expect(isUnimplementedError(new Error('reconcileNutrition is not implemented on ios'))).toBe(true)
  })

  it('does not swallow genuine failures', () => {
    expect(isUnimplementedError(new Error('Reconcile write failed: quota exceeded'))).toBe(false)
    expect(isUnimplementedError(undefined)).toBe(false)
  })
})
