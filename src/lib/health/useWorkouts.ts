import { useCallback, useEffect, useState } from 'react'
import { health } from './index'
import {
  ambientActiveKcal,
  contributingActiveKcal,
  demoWorkoutDay,
  getIgnoredWorkoutIds,
  isWorkoutDemo,
  setWorkoutIgnored,
  WORKOUTS_CHANGED_EVENT,
  type Workout,
  type WorkoutDay,
} from './workouts'
import { isHealthConnected } from './connection'
import { localDate } from '../time'
import { ENTRIES_CHANGED_EVENT } from '../diary-cache'

export interface WorkoutRow extends Workout {
  ignored: boolean
}

export interface WorkoutsData {
  loading: boolean
  rows: WorkoutRow[]
  ambient: number
  /** Active kcal counting toward Out (ambient + non-ignored workouts). */
  contributing: number
  /** Whether the Activity section should render at all (day-level, DAY view). */
  hasData: boolean
  ignore: (id: string) => void
  restore: (id: string) => void
  refresh: () => void
}

function startOfToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

async function fetchToday(demo: boolean): Promise<WorkoutDay> {
  if (demo) return demoWorkoutDay()
  const available = await health.isAvailable()
  if (!available || !isHealthConnected()) return { workouts: [], totalActive: 0 }
  const [workouts, energy] = await Promise.all([
    health.readWorkouts(startOfToday()),
    health.readEnergy(startOfToday()),
  ])
  const today = localDate()
  const totalActive = energy.active.filter((d) => d.day === today).reduce((s, d) => s + d.kcal, 0)
  return { workouts, totalActive }
}

/**
 * Today's workouts + ignore state for the Diary Activity section. Ignoring is
 * reactive: `setWorkoutIgnored` fires WORKOUTS_CHANGED, which both this hook and
 * the Energy Balance card's data hook listen to, so Out updates in real time.
 */
export function useWorkouts(): WorkoutsData {
  const demo = isWorkoutDemo()
  const [loading, setLoading] = useState(true)
  const [day, setDay] = useState<WorkoutDay>({ workouts: [], totalActive: 0 })
  const [ignored, setIgnoredState] = useState<Set<string>>(() => getIgnoredWorkoutIds())

  const load = useCallback(async () => {
    setIgnoredState(getIgnoredWorkoutIds())
    const d = await fetchToday(demo)
    setDay(d)
    setLoading(false)
  }, [demo])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
    const onChange = () => setIgnoredState(getIgnoredWorkoutIds())
    const onEntries = () => void load()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    window.addEventListener(WORKOUTS_CHANGED_EVENT, onChange)
    window.addEventListener(ENTRIES_CHANGED_EVENT, onEntries)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener(WORKOUTS_CHANGED_EVENT, onChange)
      window.removeEventListener(ENTRIES_CHANGED_EVENT, onEntries)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load])

  const rows: WorkoutRow[] = day.workouts.map((w) => ({ ...w, ignored: ignored.has(w.id) }))
  const ambient = ambientActiveKcal(day)

  return {
    loading,
    rows,
    ambient,
    contributing: contributingActiveKcal(day, ignored),
    hasData: day.workouts.length > 0 || ambient > 0,
    ignore: (id: string) => setWorkoutIgnored(id, true),
    restore: (id: string) => setWorkoutIgnored(id, false),
    refresh: () => void load(),
  }
}
