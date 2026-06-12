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
}

const KEY = 'calorie-tracker.settings.v1'

const defaults: UserSettings = {
  reasoningModel: '',
  visionModel: '',
  dailyKcal: 2200,
  dailyProteinG: 160,
  reminders: [],
  savePhotosToAlbum: true,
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
