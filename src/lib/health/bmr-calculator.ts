import type { Sex } from '../settings'

/**
 * Basal metabolic rate — the "Calories Out" foundation.
 *
 * the user uses a Whoop and has no Apple Watch, so Apple Health has no basal energy
 * to read (contrary to a long-standing false comment: HealthKit does NOT derive
 * basal from the Health profile without a wearable). So the app computes basal
 * itself from the Settings profile via the Mifflin-St Jeor equation, and treats
 * Apple Health as an optional source of *active* energy and weight on top.
 *
 * Pure + tested: no React, no localStorage, no native bridge.
 */

const LB_PER_KG = 2.2046226218

/** lb → kg. Inverse of `health.kgToLb` (which lives in index.ts, the native
 *  bridge). Kept here because it's plain math, not a HealthKit call. */
export function lbToKg(lb: number): number {
  return lb / LB_PER_KG
}

/**
 * Full years between a "YYYY-MM-DD" birth date and `today` (device local).
 * Settings stores the birth date rather than an age so the age can never go
 * stale. Returns null for a missing/malformed date or an implausible result
 * (future date, 130+), matching computeBmr's "invalid → null" convention.
 */
export function ageFromBirthDate(birthDate: string | null, today: Date = new Date()): number | null {
  if (!birthDate) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  let age = today.getFullYear() - y
  const beforeBirthday =
    today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)
  if (beforeBirthday) age--
  return age > 0 && age < 130 ? age : null
}

export interface BmrProfile {
  heightCm: number | null
  ageYears: number | null
  sex: Sex | null
  /** Body mass in **kg** (the formula's native unit). Callers holding lb
   *  should convert with `lbToKg` first. */
  weightKg: number | null
}

/**
 * Mifflin-St Jeor resting/basal energy expenditure (kcal/day):
 *
 *   10·kg + 6.25·cm − 5·age + (male ? +5 : −161)
 *
 * Returns `null` when any input is missing, non-finite, or non-positive, so a
 * caller can treat "profile incomplete" identically to "no data" — the Diary
 * then prompts the user to fill their profile instead of showing a wrong Out.
 */
export function computeBmr(p: BmrProfile): number | null {
  const { heightCm, ageYears, sex, weightKg } = p
  if (heightCm == null || ageYears == null || sex == null || weightKg == null) return null
  if (![heightCm, ageYears, weightKg].every((n) => Number.isFinite(n) && n > 0)) return null
  const base = 10 * weightKg + 6.25 * heightCm - 5 * ageYears
  const bmr = base + (sex === 'male' ? 5 : -161)
  return Math.round(bmr)
}
