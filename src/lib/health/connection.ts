/**
 * Shared Apple Health connection + sync state (localStorage).
 *
 * iOS can't reliably report HealthKit READ-grant status, so "connected" is a
 * client-side flag we set when the user taps Connect and authorization
 * resolves. Both the Settings HealthPanel (plumbing) and the Energy Balance
 * dashboard card read these, so they live in one place.
 */

import { Capacitor } from '@capacitor/core'

/**
 * Synchronous "are we inside the native iOS shell?" check. HealthKit only
 * exists in the Capacitor app — in Safari / the web PWA this is false. Using
 * the sync check (rather than the async `health.isAvailable()` probe) lets the
 * UI decide between "web → install the iOS app" and "native → Connect" with no
 * null/loading window where a dead button could flash.
 */
export function isHealthNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

export const HEALTH_CONNECTED_KEY = 'health.connected.v1'
export const HEALTH_LAST_SYNC_KEY = 'health.lastSyncAt.v1'
export const HEALTH_SCOPE_VERSION_KEY = 'health.authScopeVersion'
const HEALTH_DEMO_KEY = 'health.energyDemo.v1'

export function isHealthConnected(): boolean {
  try {
    return localStorage.getItem(HEALTH_CONNECTED_KEY) === '1'
  } catch {
    return false
  }
}

export function setHealthConnected(connected: boolean): void {
  try {
    if (connected) localStorage.setItem(HEALTH_CONNECTED_KEY, '1')
    else localStorage.removeItem(HEALTH_CONNECTED_KEY)
  } catch {
    // best-effort
  }
}

export function getHealthLastSync(): number | null {
  try {
    const raw = localStorage.getItem(HEALTH_LAST_SYNC_KEY)
    return raw ? Number(raw) : null
  } catch {
    return null
  }
}

export function setHealthLastSync(ms: number): void {
  try {
    localStorage.setItem(HEALTH_LAST_SYNC_KEY, String(ms))
  } catch {
    // best-effort
  }
}

/**
 * The auth scope version this user last authorized (see SCOPE_VERSION in
 * index.ts). Defaults to 0 for anyone who authorized before versioning existed
 * — so their first post-deploy mount always trails the current version and
 * triggers the one-time re-request. Never throws.
 */
export function getAckedScopeVersion(): number {
  try {
    const raw = localStorage.getItem(HEALTH_SCOPE_VERSION_KEY)
    const n = raw == null ? 0 : Number(raw)
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

export function setAckedScopeVersion(v: number): void {
  try {
    localStorage.setItem(HEALTH_SCOPE_VERSION_KEY, String(v))
  } catch {
    // best-effort
  }
}

/**
 * One-time scope migration for already-connected users. Pure + dependency-
 * injected so it's unit-testable and free of React/Capacitor coupling: the
 * HealthPanel wires in the real `requestAuthorization` + `persist`.
 *
 * Re-requests authorization exactly once when the user is connected on-device
 * but their acknowledged scope version trails `current` — then persists
 * `current` so it never fires again. Because HealthKit's requestAuthorization
 * only presents *undetermined* types, a user who already granted everything
 * sees no sheet; only a user missing a newly-added scope gets one prompt.
 * Returns whether the re-request ran.
 */
export async function runScopeMigration(deps: {
  stored: number
  current: number
  native: boolean
  available: boolean
  connected: boolean
  requestAuthorization: () => Promise<{ granted: boolean }>
  persist: (v: number) => void
}): Promise<boolean> {
  const { stored, current, native, available, connected } = deps
  if (!native || !available || !connected || stored >= current) return false
  await deps.requestAuthorization()
  deps.persist(current)
  return true
}

/**
 * Preview flag for the Energy Balance card. HealthKit is unavailable in a
 * browser, so on web the card would only ever show the "Connect" CTA — the user
 * couldn't eyeball the populated UI on a Vercel preview. Appending
 * `?energyDemo=1` flips the card into mock-data mode (and sticks via
 * localStorage so SPA navigation keeps it); `?energyDemo=0` clears it.
 * Has no effect on real on-device data — it only fabricates numbers when
 * there's no live HealthKit to read.
 */
export function isEnergyDemo(): boolean {
  try {
    const params = new URLSearchParams(window.location.search)
    const q = params.get('energyDemo')
    if (q === '1' || q === 'true') {
      localStorage.setItem(HEALTH_DEMO_KEY, '1')
      return true
    }
    if (q === '0' || q === 'false') {
      localStorage.removeItem(HEALTH_DEMO_KEY)
      return false
    }
    return localStorage.getItem(HEALTH_DEMO_KEY) === '1'
  } catch {
    return false
  }
}
