import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  runScopeMigration,
  getAckedScopeVersion,
  setAckedScopeVersion,
  HEALTH_SCOPE_VERSION_KEY,
} from './connection'

const connectedDeps = () => ({
  native: true,
  available: true,
  connected: true,
  requestAuthorization: vi.fn(async () => ({ granted: true })),
  persist: vi.fn(),
})

describe('runScopeMigration', () => {
  it('re-requests once when the stored version trails, then bumps it', async () => {
    const d = { ...connectedDeps(), stored: 1, current: 2 }
    const ran = await runScopeMigration(d)
    expect(ran).toBe(true)
    expect(d.requestAuthorization).toHaveBeenCalledTimes(1)
    expect(d.persist).toHaveBeenCalledWith(2)
  })

  it('does NOT re-request on a subsequent mount once acknowledged', async () => {
    const d = { ...connectedDeps(), stored: 2, current: 2 }
    const ran = await runScopeMigration(d)
    expect(ran).toBe(false)
    expect(d.requestAuthorization).not.toHaveBeenCalled()
    expect(d.persist).not.toHaveBeenCalled()
  })

  it('never fires for a user who is not connected (they use the Connect button)', async () => {
    const d = { ...connectedDeps(), connected: false, stored: 0, current: 2 }
    expect(await runScopeMigration(d)).toBe(false)
    expect(d.requestAuthorization).not.toHaveBeenCalled()
  })

  it('never fires off-device or when HealthKit is unavailable', async () => {
    const off = { ...connectedDeps(), native: false, stored: 0, current: 2 }
    expect(await runScopeMigration(off)).toBe(false)
    const noHk = { ...connectedDeps(), available: false, stored: 0, current: 2 }
    expect(await runScopeMigration(noHk)).toBe(false)
    expect(off.requestAuthorization).not.toHaveBeenCalled()
    expect(noHk.requestAuthorization).not.toHaveBeenCalled()
  })

  it('treats a legacy user (never versioned → 0) as trailing', async () => {
    const d = { ...connectedDeps(), stored: 0, current: 2 }
    expect(await runScopeMigration(d)).toBe(true)
    expect(d.persist).toHaveBeenCalledWith(2)
  })
})

describe('acked scope version storage', () => {
  beforeEach(() => localStorage.removeItem(HEALTH_SCOPE_VERSION_KEY))

  it('defaults to 0 before anything is stored', () => {
    expect(getAckedScopeVersion()).toBe(0)
  })

  it('round-trips a persisted version', () => {
    setAckedScopeVersion(2)
    expect(getAckedScopeVersion()).toBe(2)
  })

  it('falls back to 0 on a corrupt value', () => {
    localStorage.setItem(HEALTH_SCOPE_VERSION_KEY, 'not-a-number')
    expect(getAckedScopeVersion()).toBe(0)
  })
})
