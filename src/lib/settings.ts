/**
 * What the person chose. Targets and profile are shared with the server (it names a target in the chat only when one is
 * set); the rest belongs to this phone. Nothing is filled in for them: a target is null until they set it.
 */
import type { EnergyGoalType } from './health/energy-balance'
import { call } from './net'

export type Sex = 'male' | 'female'
export interface MealReminder { id: string; /** 24-hour "HH:mm", local. */ time: string; label: string; enabled: boolean }
export interface UserSettings {
  dailyKcal: number | null
  dailyProteinG: number | null
  energyGoalType: EnergyGoalType
  energyGoalKcal: number | null
  heightCm: number | null
  birthDate: string | null
  sex: Sex | null
  weightLb: number | null
  reminders: MealReminder[]
  savePhotosToAlbum: boolean
  dark: boolean
}

const KEY = 'calorie-tracker.settings.v2'
const UNSENT = 'calorie-tracker.settings.unsent'
export const SETTINGS_EVENT = 'ct:settings'
const defaults: UserSettings = { dailyKcal: null, dailyProteinG: null, energyGoalType: 'maintenance', energyGoalKcal: null, heightCm: null, birthDate: null, sex: null, weightLb: null, reminders: [], savePhotosToAlbum: true, dark: false }
const SHARED = ['dailyKcal', 'dailyProteinG', 'energyGoalType', 'energyGoalKcal', 'heightCm', 'birthDate', 'sex', 'weightLb'] as const

export function loadSettings(): UserSettings {
  try { return { ...defaults, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<UserSettings>) } } catch { return { ...defaults } }
}
export const applyTheme = () => {
  const dark = loadSettings().dark
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#1c1c1b' : '#f1ebdd')
}
function store(s: UserSettings) {
  localStorage.setItem(KEY, JSON.stringify(s))
  applyTheme()
  window.dispatchEvent(new Event(SETTINGS_EVENT))
}
/** Saves only what is named, so an old copy of the rest can never go back over a newer one. Shared fields are sent, or wait here. */
export function saveSettings(patch: Partial<UserSettings>): void {
  const before = loadSettings()
  const unsent = JSON.parse(localStorage.getItem(UNSENT) ?? '{}') as Record<string, unknown>
  for (const k of SHARED) if (k in patch && before[k] !== patch[k]) unsent[k] = patch[k]
  localStorage.setItem(UNSENT, JSON.stringify(unsent))
  store({ ...before, ...patch })
  void syncSettings()
}

let running: Promise<void> | null = null
let again = false
export function syncSettings(): Promise<void> {
  if (running) again = true
  running ??= (async () => {
    try {
      for (;;) {
        const unsent = localStorage.getItem(UNSENT) ?? '{}'
        if (unsent === '{}') break
        await call('/api/settings', { method: 'PUT', body: JSON.parse(unsent) })
        const now = JSON.parse(localStorage.getItem(UNSENT) ?? '{}') as Record<string, unknown>
        for (const [k, v] of Object.entries(JSON.parse(unsent) as Record<string, unknown>)) if (now[k] === v) delete now[k]
        localStorage.setItem(UNSENT, JSON.stringify(now))
      }
      const { settings } = await call<{ settings: Partial<UserSettings> | null }>('/api/settings')
      if (!settings) return
      const mine = JSON.parse(localStorage.getItem(UNSENT) ?? '{}') as Record<string, unknown> // changed while this was on its way
      const local = loadSettings(), merged = { ...local } as Record<string, unknown>
      for (const k of SHARED) if (k in settings && !(k in mine)) merged[k] = settings[k]
      if (JSON.stringify(merged) !== JSON.stringify(local)) store(merged as unknown as UserSettings)
    } catch { /* no connection: the phone's copy is used and sent later */ } finally { running = null }
    if (again) { again = false; void syncSettings() }
  })()
  return running
}
export function startSettings() {
  applyTheme()
  void syncSettings()
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void syncSettings() })
}
