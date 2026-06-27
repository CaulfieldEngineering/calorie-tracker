import { useCallback, useEffect, useState } from 'react'
import { health, type WeightSample } from './index'
import {
  evaluateEnergyBalance,
  type EnergyBalance,
  type EnergyGoal,
} from './energy-balance'
import { isEnergyDemo, isHealthConnected, getHealthLastSync } from './connection'
import { loadSettings } from '../settings'
import { listEntries } from '../api'
import { localDate, localOffsetMinutes } from '../time'
import { ENTRIES_CHANGED_EVENT } from '../diary-cache'

export interface EnergyBalanceData {
  loading: boolean
  /** Energy In — today's consumed kcal. Available on web too (from the diary). */
  consumed: number | null
  /** Energy Out split — null until HealthKit is connected/available. */
  energy: { active: number; basal: number } | null
  weight: WeightSample | null
  /** Recent weight samples (ascending by date) for the mini sparkline. */
  weightSeries: WeightSample[]
  goal: EnergyGoal
  /** HealthKit reachable on this platform (false on web). null while probing. */
  available: boolean | null
  /** User has tapped Connect and authorization resolved. */
  connected: boolean
  /** Preview mode — fabricated numbers so the card is reviewable on web. */
  demo: boolean
  lastSync: number | null
  /** Computed balance — present only when energy is known (or demo). */
  balance: EnergyBalance | null
  error: string | null
  refresh: () => void
}

function startOfToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

function goalFromSettings(): EnergyGoal {
  const s = loadSettings()
  return { type: s.energyGoalType, kcal: s.energyGoalKcal }
}

/** Fabricated numbers for ?energyDemo=1 — realistic for Joe (no wearable, so
 *  active = 0 and basal carries Out). Lets the card be eyeballed on web. */
const DEMO: { consumed: number; active: number; basal: number; weightSeries: WeightSample[] } = {
  consumed: 1450,
  active: 0,
  basal: 1680,
  // 14-day gently-declining trend so the sparkline has something to show.
  weightSeries: Array.from({ length: 14 }, (_, i) => {
    const d = new Date()
    d.setDate(d.getDate() - (13 - i))
    return {
      uuid: `demo-${i}`,
      date: d.toISOString(),
      kg: 83.4 - i * 0.07,
      source: 'Demo',
    }
  }),
}

/**
 * Assembles the Energy Balance card's data.
 *
 * - Energy In always comes from the diary (works on web).
 * - Energy Out + weight come from HealthKit (native + connected only); on web
 *   they stay null and the card shows a Connect CTA for that half.
 * - Recomputes when a meal is logged (ENTRIES_CHANGED_EVENT) and on app
 *   foreground, so the card tracks the day live.
 */
export function useEnergyBalance(): EnergyBalanceData {
  const demo = isEnergyDemo()
  const [loading, setLoading] = useState(true)
  const [consumed, setConsumed] = useState<number | null>(null)
  const [energy, setEnergy] = useState<{ active: number; basal: number } | null>(null)
  const [weight, setWeight] = useState<WeightSample | null>(null)
  const [weightSeries, setWeightSeries] = useState<WeightSample[]>([])
  const [available, setAvailable] = useState<boolean | null>(null)
  const [connected, setConnected] = useState<boolean>(() => isHealthConnected())
  const [lastSync, setLastSync] = useState<number | null>(() => getHealthLastSync())
  const [goal, setGoal] = useState<EnergyGoal>(() => goalFromSettings())
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    setGoal(goalFromSettings())
    setLastSync(getHealthLastSync())

    if (demo) {
      setAvailable(true)
      setConnected(true)
      setConsumed(DEMO.consumed)
      setEnergy({ active: DEMO.active, basal: DEMO.basal })
      setWeightSeries(DEMO.weightSeries)
      setWeight(DEMO.weightSeries[DEMO.weightSeries.length - 1])
      setLoading(false)
      return
    }

    // Energy In — always, even on web.
    try {
      const today = localDate()
      const entries = await listEntries({ from: today, to: today, offsetMinutes: localOffsetMinutes() })
      setConsumed(entries.reduce((s, e) => s + (e.Calories ?? 0), 0))
    } catch (e) {
      setConsumed(null)
      setError(e instanceof Error ? e.message : String(e))
    }

    // Energy Out + weight — HealthKit only.
    const av = await health.isAvailable()
    setAvailable(av)
    const conn = isHealthConnected()
    setConnected(conn)
    if (av && conn) {
      try {
        const [energyRes, weights] = await Promise.all([
          health.readEnergy(startOfToday()),
          health.readWeight((() => {
            const d = new Date()
            d.setDate(d.getDate() - 90)
            return d
          })()),
        ])
        setEnergy({
          active: energyRes.active.reduce((s, d) => s + d.kcal, 0),
          basal: energyRes.basal.reduce((s, d) => s + d.kcal, 0),
        })
        // Last 14 days for the sparkline (readWeight returns ascending).
        const recent = weights.slice(-14)
        setWeightSeries(recent)
        setWeight(recent.length ? recent[recent.length - 1] : null)
      } catch (e) {
        setEnergy(null)
        setError(e instanceof Error ? e.message : String(e))
      }
    } else {
      setEnergy(null)
      setWeight(null)
      setWeightSeries([])
    }
    setLoading(false)
  }, [demo])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      await load()
      if (cancelled) {
        /* state setters are no-ops after unmount; nothing to undo */
      }
    })()
    // Re-pull when a meal is logged/deleted or the app returns to foreground.
    const onEntries = () => void load()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    window.addEventListener(ENTRIES_CHANGED_EVENT, onEntries)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.removeEventListener(ENTRIES_CHANGED_EVENT, onEntries)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])

  const balance: EnergyBalance | null =
    consumed != null && energy != null
      ? evaluateEnergyBalance({ consumed, active: energy.active, basal: energy.basal }, goal)
      : null

  return {
    loading,
    consumed,
    energy,
    weight,
    weightSeries,
    goal,
    available,
    connected,
    demo,
    lastSync,
    balance,
    error,
    refresh: () => void load(),
  }
}
