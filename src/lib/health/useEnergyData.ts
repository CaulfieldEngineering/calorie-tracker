import { useCallback, useEffect, useState } from 'react'
import { health, type WeightSample } from './index'
import { uploadWeightSamples } from '../api'
import type { DailyEnergy, EnergyGoal } from './energy-balance'
import { isEnergyDemo, isHealthConnected, getHealthLastSync } from './connection'
import { ageFromBirthDate, computeBmr, lbToKg } from './bmr-calculator'
import {
  buildWorkoutModel,
  demoWorkoutDay,
  isWorkoutDemo,
  loadWorkoutState,
  WORKOUTS_CHANGED_EVENT,
  type WorkoutDay,
} from './workouts'
import { loadSettings, saveSettings, SETTINGS_EVENT } from '../settings'
import { listEntries, listWeights, weighedAt } from '../api'
import { localDate, localOffsetMinutes, shiftDateString } from '../time'
import { dayOf, ENTRIES_CHANGED_EVENT } from '../diary'

/**
 * Replace today's active with the "contributing" active — total minus ignored
 * workouts (auto-ignored duplicates + user-ignored), computed by the shared
 * cluster model so the card's Out matches the Diary Activity section exactly.
 * No-op when the day has no discrete workouts (no wearable, or off-device).
 */
function applyWorkoutAdjustment(days: DailyEnergy[], workoutDay: WorkoutDay): DailyEnergy[] {
  if (workoutDay.workouts.length === 0) return days
  const today = localDate()
  const contributing = buildWorkoutModel(workoutDay, loadWorkoutState()).contributing
  return days.map((d) => (d.day === today && d.basal != null ? { ...d, active: contributing } : d))
}

export interface EnergyData {
  loading: boolean
  /** Ascending oldest→today, up to `windowDays` entries. */
  days: DailyEnergy[]
  weightSeries: WeightSample[]
  goal: EnergyGoal
  available: boolean | null
  connected: boolean
  demo: boolean
  lastSync: number | null
  error: string | null
  refresh: () => void
}

function goalFromSettings(): EnergyGoal {
  const s = loadSettings()
  // A goal without its number is no goal yet.
  return s.energyGoalKcal === null ? { type: 'maintenance', kcal: 0 } : { type: s.energyGoalType, kcal: s.energyGoalKcal }
}

function startOfDayLocal(yyyyMmDd: string): Date {
  const [y, m, d] = yyyyMmDd.split('-').map(Number)
  return new Date(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0)
}

function enumerateDays(from: string, to: string): string[] {
  const out: string[] = []
  let cur = from
  for (let i = 0; i < 400; i++) {
    out.push(cur)
    if (cur === to) break
    cur = shiftDateString(cur, 1)
  }
  return out
}

/** Deterministic mock series so ?energyDemo=1 looks realistic (no wearable →
 *  active 0, basal carries Out) and is stable across refreshes. */
function demoDays(windowDays: number): { days: DailyEnergy[]; weightSeries: WeightSample[] } {
  const today = localDate()
  const start = shiftDateString(today, -(windowDays - 1))
  const dates = enumerateDays(start, today)
  const days: DailyEnergy[] = dates.map((day, i) => ({
    day,
    consumed: 1350 + ((i * 137) % 500),
    protein: 110 + ((i * 17) % 60),
    carbs: 140 + ((i * 29) % 80),
    fat: 55 + ((i * 13) % 40),
    active: 0,
    basal: 1650 + ((i * 53) % 80),
  }))
  const weightSeries: WeightSample[] = dates.map((day, i) => ({
    uuid: `demo-${i}`,
    date: startOfDayLocal(day).toISOString(),
    kg: 83.4 - i * (0.8 / Math.max(1, dates.length - 1)),
    source: 'Demo',
  }))
  return { days, weightSeries }
}

/** One day's food-derived totals, keyed by local date. */
export type DayMacros = { consumed: number; protein: number; carbs: number; fat: number }

/**
 * Assemble the per-day energy series (pure — unit-tested directly).
 *
 * Basal is the profile-derived BMR (constant across the window), NOT Apple
 * Health — HealthKit has no basal without a wearable. Active comes from Apple
 * Health only when it's available AND connected (`healthReady`); otherwise 0.
 * When the profile is incomplete (`bmr == null`) the day carries null energy —
 * the same "no data" shape the averages already exclude — so the Diary shows a
 * "complete your profile" hint rather than a wrong Out.
 */
export function buildDailyEnergy(params: {
  days: string[]
  macrosByDay: Map<string, DayMacros>
  activeByDay: Map<string, number>
  bmr: number | null
  healthReady: boolean
}): DailyEnergy[] {
  const { days, macrosByDay, activeByDay, bmr, healthReady } = params
  return days.map((day) => {
    const m = macrosByDay.get(day) ?? { consumed: 0, protein: 0, carbs: 0, fat: 0 }
    const energy =
      bmr != null
        ? { active: healthReady ? (activeByDay.get(day) ?? 0) : 0, basal: bmr }
        : { active: null, basal: null }
    return { day, consumed: m.consumed, protein: m.protein, carbs: m.carbs, fat: m.fat, ...energy }
  })
}

/**
 * Loads the last `windowDays` days of energy plus a weight series. Energy In +
 * macros come from the diary (always, works on web). Energy Out = basal (BMR
 * computed from the Settings profile — works everywhere, no wearable needed) +
 * active (Apple Health, 0 when disconnected/off-device). Weight still needs
 * HealthKit. Days without a computable BMR (profile incomplete) carry null
 * energy and are excluded from averages. Recomputes on meal log + foreground.
 */
export function useEnergyData(windowDays: number): EnergyData {
  const demo = isEnergyDemo() || isWorkoutDemo()
  const [loading, setLoading] = useState(true)
  const [days, setDays] = useState<DailyEnergy[]>([])
  const [weightSeries, setWeightSeries] = useState<WeightSample[]>([])
  const [goal, setGoal] = useState<EnergyGoal>(() => goalFromSettings())
  const [available, setAvailable] = useState<boolean | null>(null)
  const [connected, setConnected] = useState<boolean>(() => isHealthConnected())
  const [lastSync, setLastSync] = useState<number | null>(() => getHealthLastSync())
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    setGoal(goalFromSettings())
    setLastSync(getHealthLastSync())

    if (demo) {
      const d = demoDays(windowDays)
      setAvailable(true)
      setConnected(true)
      setDays(applyWorkoutAdjustment(d.days, demoWorkoutDay()))
      setWeightSeries(d.weightSeries)
      setLoading(false)
      return
    }

    const today = localDate()
    const start = shiftDateString(today, -(windowDays - 1))
    const offset = localOffsetMinutes()

    // Energy In + macros — diary, always available.
    const macrosByDay = new Map<string, DayMacros>()
    try {
      const entries = await listEntries({ from: start, to: today, offsetMinutes: offset })
      for (const e of entries) {
        const day = dayOf(e)
        const cur = macrosByDay.get(day) ?? { consumed: 0, protein: 0, carbs: 0, fat: 0 }
        cur.consumed += e.Calories ?? 0
        cur.protein += e.Protein_g ?? 0
        cur.carbs += e.Carbs_g ?? 0
        cur.fat += e.Fat_g ?? 0
        macrosByDay.set(day, cur)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }

    // Active energy + weight — HealthKit only. (Basal is computed below from
    // the profile, not read from Health.)
    const av = await health.isAvailable()
    setAvailable(av)
    const conn = isHealthConnected()
    setConnected(conn)
    const activeByDay = new Map<string, number>()
    let weights: WeightSample[] = []
    if (av && conn) {
      try {
        const startDate = startOfDayLocal(start)
        const [energyRes, w] = await Promise.all([
          health.readEnergy(startDate),
          health.readWeight(startDate),
        ])
        // energyRes.basal is intentionally ignored — HealthKit has no basal
        // without an Apple Watch, and the BMR estimate is authoritative here.
        for (const r of energyRes.active) activeByDay.set(r.day, r.kcal)
        weights = w
        // Keep the server weight log in step with Apple Health (idempotent by sample uuid).
        void uploadWeightSamples(w.map((x) => ({ uuid: x.uuid, date: x.date, kg: x.kg, source: x.source ?? 'Apple Health' }))).catch(() => {})
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      }
    }

    // Readings typed in the app count like the ones Apple Health gave.
    try {
      const have = new Set(weights.map((w) => w.uuid)), since = startOfDayLocal(start)
      const typed = (await listWeights()).filter((w) => !w.HKUUID || !have.has(w.HKUUID)).map((w) => ({ uuid: w.HKUUID ?? `app-${w.Id}`, date: weighedAt(w).toISOString(), kg: w.Weight_kg }))
      weights = [...weights, ...typed].filter((w) => new Date(w.date) >= since).sort((a, b) => a.date.localeCompare(b.date))
    } catch { /* without a connection the last copy is used */ }

    // Basal = BMR from the Settings profile. Best-effort: refresh the stored
    // BMR weight from the latest Apple Health reading so basal tracks real
    // weight; when Health is disconnected we keep the stored value so Out stays
    // populated. The value-diff guard avoids a write on every refresh.
    const settings = loadSettings()
    let weightLbForBmr = settings.weightLb
    if (weights.length) {
      const latestLb = Math.round(health.kgToLb(weights[weights.length - 1].kg) * 10) / 10
      if (latestLb !== settings.weightLb) {
        weightLbForBmr = latestLb
        saveSettings({ weightLb: latestLb })
      }
    }
    const bmr = computeBmr({
      heightCm: settings.heightCm,
      ageYears: ageFromBirthDate(settings.birthDate),
      sex: settings.sex,
      weightKg: weightLbForBmr != null ? lbToKg(weightLbForBmr) : null,
    })

    const built = buildDailyEnergy({
      days: enumerateDays(start, today),
      macrosByDay,
      activeByDay,
      bmr,
      healthReady: av && conn,
    })

    // Subtract ignored workouts (Diary Activity section) from today's active.
    const workoutDay: WorkoutDay =
      av && conn
        ? {
            workouts: await health.readWorkouts(startOfDayLocal(today)),
            totalActive: activeByDay.get(today) ?? 0,
          }
        : { workouts: [], totalActive: 0 }

    setDays(applyWorkoutAdjustment(built, workoutDay))
    setWeightSeries(weights)
    setLoading(false)
  }, [demo, windowDays])

  useEffect(() => {
    // load() sets state asynchronously after its fetches; the initial
    // synchronous resets (goal/lastSync) mirror Diary's effect pattern.
     
    void load()
    const onEntries = () => void load()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    window.addEventListener(ENTRIES_CHANGED_EVENT, onEntries)
    window.addEventListener(WORKOUTS_CHANGED_EVENT, onEntries)
    window.addEventListener(SETTINGS_EVENT, onEntries)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener(ENTRIES_CHANGED_EVENT, onEntries)
      window.removeEventListener(WORKOUTS_CHANGED_EVENT, onEntries)
      window.removeEventListener(SETTINGS_EVENT, onEntries)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])

  return {
    loading,
    days,
    weightSeries,
    goal,
    available,
    connected,
    demo,
    lastSync,
    error,
    refresh: () => void load(),
  }
}
