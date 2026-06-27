import { useCallback, useEffect, useState } from 'react'
import { health, type WeightSample } from './index'
import type { DailyEnergy, EnergyGoal } from './energy-balance'
import { isEnergyDemo, isHealthConnected, getHealthLastSync } from './connection'
import { loadSettings } from '../settings'
import { listEntries } from '../api'
import { entryLocalDate, localDate, localOffsetMinutes, shiftDateString } from '../time'
import { ENTRIES_CHANGED_EVENT } from '../diary-cache'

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
  return { type: s.energyGoalType, kcal: s.energyGoalKcal }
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

/**
 * Loads the last `windowDays` days of energy (consumed from the diary, burned
 * from HealthKit) plus a weight series. Energy In always loads (works on web);
 * Out/weight need HealthKit, so off-device those days carry null energy and are
 * excluded from averages. Recomputes on meal log + foreground.
 */
export function useEnergyData(windowDays: number): EnergyData {
  const demo = isEnergyDemo()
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
      setDays(d.days)
      setWeightSeries(d.weightSeries)
      setLoading(false)
      return
    }

    const today = localDate()
    const start = shiftDateString(today, -(windowDays - 1))
    const offset = localOffsetMinutes()

    // Energy In + macros — diary, always available.
    type DayMacros = { consumed: number; protein: number; carbs: number; fat: number }
    const macrosByDay = new Map<string, DayMacros>()
    try {
      const entries = await listEntries({ from: start, to: today, offsetMinutes: offset })
      for (const e of entries) {
        const day = entryLocalDate(e.DateTime, offset)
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

    // Energy Out + weight — HealthKit only.
    const av = await health.isAvailable()
    setAvailable(av)
    const conn = isHealthConnected()
    setConnected(conn)
    const activeByDay = new Map<string, number>()
    const basalByDay = new Map<string, number>()
    let weights: WeightSample[] = []
    if (av && conn) {
      try {
        const startDate = startOfDayLocal(start)
        const [energyRes, w] = await Promise.all([
          health.readEnergy(startDate),
          health.readWeight(startDate),
        ])
        for (const r of energyRes.active) activeByDay.set(r.day, r.kcal)
        for (const r of energyRes.basal) basalByDay.set(r.day, r.kcal)
        weights = w
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      }
    }

    const built: DailyEnergy[] = enumerateDays(start, today).map((day) => {
      const m = macrosByDay.get(day) ?? { consumed: 0, protein: 0, carbs: 0, fat: 0 }
      const basal = basalByDay.get(day)
      // A real energy day needs a positive basal (profile-derived); active can
      // legitimately be 0 without a wearable. Missing/zero basal = no data.
      const energy =
        av && conn && basal != null && basal > 0
          ? { active: activeByDay.get(day) ?? 0, basal }
          : { active: null, basal: null }
      return { day, consumed: m.consumed, protein: m.protein, carbs: m.carbs, fat: m.fat, ...energy }
    })

    setDays(built)
    setWeightSeries(weights)
    setLoading(false)
  }, [demo, windowDays])

  useEffect(() => {
    // load() sets state asynchronously after its fetches; the initial
    // synchronous resets (goal/lastSync) mirror Diary's effect pattern.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
    const onEntries = () => void load()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    window.addEventListener(ENTRIES_CHANGED_EVENT, onEntries)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener(ENTRIES_CHANGED_EVENT, onEntries)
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
