import { describe, it, expect, beforeEach } from 'vitest'
import { __acquireRateLimitForTests, __resetRateLimitForTests } from './nocodb'

/**
 * Smoke test for the #110 token-bucket rate limiter.
 *
 * Configured at 4 req/s sustained / 4 burst inside nocodb.ts.
 * 20 acquires fired back-to-back should complete in roughly
 *   20 / 4 = 5 seconds
 * (first 4 immediate, then ~1s per group of 4). We allow a
 * generous tolerance for setTimeout precision + CI jitter:
 *   4.0s ≤ elapsed ≤ 7.0s
 */
describe('NocoDB rate limiter (#110)', () => {
  beforeEach(() => {
    __resetRateLimitForTests()
  })

  it('paces 20 rapid acquires to ~4 req/s', async () => {
    const start = Date.now()
    await Promise.all(
      Array.from({ length: 20 }, () => __acquireRateLimitForTests('TEST')),
    )
    const elapsed = Date.now() - start

    // First 4 fire instantly; remaining 16 in groups of 4 each
    // wait ~1s for the window to free up. Theoretical minimum
    // is just under 4s for 5 batches of 4.
    expect(elapsed).toBeGreaterThan(3_500)
    // CI jitter cap. 7s is comfortably above the theoretical
    // ceiling and still flags a regression that pushes us toward
    // the old uncapped behaviour or a serialisation bug.
    expect(elapsed).toBeLessThan(7_000)
  }, 10_000)

  it('first 4 acquires complete in <100ms (no waiting)', async () => {
    const start = Date.now()
    await Promise.all(
      Array.from({ length: 4 }, () => __acquireRateLimitForTests('TEST')),
    )
    const elapsed = Date.now() - start
    // No throttling for the first burst — should be microtask-fast.
    expect(elapsed).toBeLessThan(100)
  })

  it('5th acquire waits ~1s for window to clear', async () => {
    // Fire 4 to fill the window
    await Promise.all(
      Array.from({ length: 4 }, () => __acquireRateLimitForTests('TEST')),
    )
    const start = Date.now()
    await __acquireRateLimitForTests('TEST')
    const elapsed = Date.now() - start
    expect(elapsed).toBeGreaterThan(800)
    expect(elapsed).toBeLessThan(1_200)
  }, 5_000)
})
