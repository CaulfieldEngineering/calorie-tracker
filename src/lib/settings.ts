import type { EnergyGoalType } from './health/energy-balance'
import { pushSettingsSoon } from './settings-sync'

/** Biological sex, as required by the Mifflin-St Jeor BMR formula. */
export type Sex = 'male' | 'female'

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
  /**
   * BMR profile (Mifflin-St Jeor). Drives "Calories Out" — basal is computed
   * from these, since Apple Health has no basal energy without an Apple Watch.
   * `null` = not yet entered → basal is unknown and the Diary prompts to fill
   * the profile.
   *
   * `birthDate` is a local "YYYY-MM-DD"; age is derived at read time
   * (`ageFromBirthDate`) so it never goes stale the way a stored age would.
   * Weight is stored in **lb** to match the app's lb-everywhere display; the
   * BMR calculator converts to kg internally. When Apple Health is connected
   * it is the weight source of truth: `useEnergyData` refreshes `weightLb`
   * from the latest reading and Settings locks the field. When Health is
   * disconnected the field is editable and BMR uses the stored value — so Out
   * never goes blank.
   *
   * `null` (not `undefined`) is deliberate: it's JSON-serializable and survives
   * the `{ ...defaults, ...parsed }` merge, whereas `undefined` is dropped by
   * `JSON.stringify` and would silently revert to the default each save/load.
   */
  heightCm: number | null
  birthDate: string | null
  sex: Sex | null
  weightLb: number | null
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
  heightCm: null,
  birthDate: null,
  sex: null,
  weightLb: null,
}

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...defaults }
    const parsed = JSON.parse(raw) as Partial<UserSettings> & { ageYears?: number | null }
    const merged: UserSettings = { ...defaults, ...parsed }
    if (!Array.isArray(merged.reminders)) merged.reminders = []
    // Migration: the profile briefly stored a static age (`ageYears`). Seed an
    // approximate birth date from it (Jan 1 keeps the age correct at migration
    // time) so Calories Out keeps working; the user can set the real date in
    // Settings → Profile.
    if (merged.birthDate == null && typeof parsed.ageYears === 'number' && parsed.ageYears > 0) {
      merged.birthDate = `${new Date().getFullYear() - Math.floor(parsed.ageYears)}-01-01`
    }
    delete (merged as unknown as Record<string, unknown>).ageYears
    return merged
  } catch {
    return { ...defaults }
  }
}

export function saveSettings(s: UserSettings, opts: { fromServer?: boolean } = {}): void {
  localStorage.setItem(KEY, JSON.stringify(s))
  if (!opts.fromServer) pushSettingsSoon()
}
