import { loadSettings, saveSettings, type UserSettings } from './settings'

/**
 * Targets and profile live on the server too (api/_lib/settings-route.ts) so Claude can read and set them.
 * The phone's local settings stay the working copy:
 *  - first open with nothing on the server: the local values are sent up (migration);
 *  - otherwise the server's values win on open and when the app comes back to the front;
 *  - every local save is pushed up shortly after.
 * Only these fields are shared; reminders, models and the photo option stay on the device.
 */
const SHARED = ['dailyKcal', 'dailyProteinG', 'energyGoalType', 'energyGoalKcal', 'heightCm', 'birthDate', 'sex', 'weightLb'] as const

function pick(s: UserSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of SHARED) out[k] = s[k]
  return out
}

async function authedFetch(init?: RequestInit): Promise<Response> {
  // Same device key the rest of the app sends (src/lib/device-auth.ts).
  const { ensureEnrolled, getDeviceKey } = await import('./device-auth')
  if (!getDeviceKey()) await ensureEnrolled()
  const key = getDeviceKey()
  return fetch('/api/settings', { ...init, headers: { ...(init?.headers ?? {}), ...(key ? { 'x-device-key': key } : {}) } })
}

let timer: ReturnType<typeof setTimeout> | undefined

/** Call after a local save. */
export function pushSettingsSoon(): void {
  clearTimeout(timer)
  timer = setTimeout(() => {
    void authedFetch({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pick(loadSettings())) }).catch(() => {})
  }, 800)
}

export async function syncSettingsFromServer(): Promise<void> {
  try {
    const res = await authedFetch()
    if (!res.ok) return
    const { settings } = (await res.json()) as { settings: Record<string, unknown> | null }
    const local = loadSettings()
    if (!settings) {
      await authedFetch({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pick(local)) })
      return
    }
    const merged = { ...local } as unknown as Record<string, unknown>
    let changed = false
    for (const k of SHARED) {
      if (k in settings && JSON.stringify(settings[k]) !== JSON.stringify((local as unknown as Record<string, unknown>)[k])) {
        merged[k] = settings[k]
        changed = true
      }
    }
    if (changed) {
      saveSettings(merged as unknown as UserSettings, { fromServer: true })
      window.dispatchEvent(new Event('settings-synced'))
    }
  } catch {
    /* offline or not enrolled yet: the local copy keeps working */
  }
}

export function initSettingsSync(): void {
  void syncSettingsFromServer()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncSettingsFromServer()
  })
}
