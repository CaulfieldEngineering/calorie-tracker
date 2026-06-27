import type { EnergyGoalType } from './health/energy-balance'

export interface MealReminder {
  id: string
  /** 24h "HH:mm" local time. */
  time: string
  /** Notification body, e.g. "Log your lunch". */
  label: string
  enabled: boolean
}

export interface UserSettings {
  reasoningModel: string
  visionModel: string
  dailyKcal: number
  dailyProteinG: number
  /** Daily meal-logging reminders (devnote: reminders feature). Delivered
   *  as iOS local notifications — native shell only; the web/PWA has no
   *  background scheduler. */
  reminders: MealReminder[]
  /** Save photos taken with the in-app camera to the "Calorie Tracker"
   *  album in Photos (native shell only). Default on. */
  savePhotosToAlbum: boolean
  /**
   * Daily energy-balance goal. Drives the colour-coding on the Energy
   * Balance dashboard card. `energyGoalKcal` is the magnitude for
   * deficit/surplus (e.g. 500) or the signed net target for 'custom'.
   * Stored here (localStorage) like the other daily targets per the
   * "preferences live in Settings, not env vars" rule.
   */
  energyGoalType: EnergyGoalType
  energyGoalKcal: number
}

const KEY = 'calorie-tracker.settings.v1'

const defaults: UserSettings = {
  reasoningModel: '',
  visionModel: '',
  dailyKcal: 2200,
  dailyProteinG: 160,
  reminders: [],
  savePhotosToAlbum: true,
  energyGoalType: 'maintenance',
  energyGoalKcal: 500,
}

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...defaults }
    const parsed = JSON.parse(raw) as Partial<UserSettings>
    const merged = { ...defaults, ...parsed }
    if (!Array.isArray(merged.reminders)) merged.reminders = []
    return merged
  } catch {
    return { ...defaults }
  }
}

export function saveSettings(s: UserSettings): void {
  localStorage.setItem(KEY, JSON.stringify(s))
}
