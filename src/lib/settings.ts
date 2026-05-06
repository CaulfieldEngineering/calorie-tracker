export interface UserSettings {
  reasoningModel: string
  visionModel: string
  dailyKcal: number
  dailyProteinG: number
}

const KEY = 'calorie-tracker.settings.v1'

const defaults: UserSettings = {
  reasoningModel: '',
  visionModel: '',
  dailyKcal: 2200,
  dailyProteinG: 160,
}

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...defaults }
    const parsed = JSON.parse(raw) as Partial<UserSettings>
    return { ...defaults, ...parsed }
  } catch {
    return { ...defaults }
  }
}

export function saveSettings(s: UserSettings): void {
  localStorage.setItem(KEY, JSON.stringify(s))
}
