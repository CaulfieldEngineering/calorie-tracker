import { useCallback, useEffect, useState } from 'react'
import { health } from './index'
import {
  buildWorkoutModel,
  demoWorkoutDay,
  isWorkoutDemo,
  loadWorkoutState,
  setClusterPrimary,
  setClusterUnmerged,
  setWorkoutIgnored,
  WORKOUTS_CHANGED_EVENT,
  type Cluster,
  type WorkoutDay,
  type WorkoutState,
} from './workouts'
import { isHealthConnected } from './connection'
import { localDate } from '../time'
import { ENTRIES_CHANGED_EVENT } from '../diary-cache'

export interface WorkoutsData {
  loading: boolean
  /** Counted clusters/singletons (not user-ignored), start-time order. */
  clusters: Cluster[]
  /** User-ignored clusters (for the "Ignored (N)" collapse). */
  userIgnored: Cluster[]
  ambient: number
  /** Active kcal counting toward Out (total − duplicates − user-ignored). */
  contributing: number
  /** Whether the Activity section should render at all (day-level, DAY view). */
  hasData: boolean
  ignore: (id: string) => void
  restore: (id: string) => void
  /** Pick which source in a duplicate cluster is counted. */
  setPrimary: (key: string, id: string) => void
  /** "Treat as separate workouts" — break a duplicate cluster. */
  unmerge: (key: string) => void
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
 * Today's workouts, duplicate-clustered, for the Diary Activity section. All
 * mutations (ignore / pick primary / un-merge) fire WORKOUTS_CHANGED, which both
 * this hook and the Energy Balance card's data hook listen to — so Out and the
 * list stay in lockstep. The cluster model (`buildWorkoutModel`) is the single
 * source of truth shared with `useEnergyData`.
 */
export function useWorkouts(): WorkoutsData {
  const demo = isWorkoutDemo()
  const [loading, setLoading] = useState(true)
  const [day, setDay] = useState<WorkoutDay>({ workouts: [], totalActive: 0 })
  const [state, setState] = useState<WorkoutState>(() => loadWorkoutState())

  const load = useCallback(async () => {
    setState(loadWorkoutState())
    const d = await fetchToday(demo)
    setDay(d)
    setLoading(false)
  }, [demo])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
    const onChange = () => setState(loadWorkoutState())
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

  const model = buildWorkoutModel(day, state)

  return {
    loading,
    clusters: model.clusters.filter((c) => !c.userIgnored),
    userIgnored: model.clusters.filter((c) => c.userIgnored),
    ambient: model.ambient,
    contributing: model.contributing,
    hasData: day.workouts.length > 0 || model.ambient > 0,
    ignore: (id: string) => setWorkoutIgnored(id, true),
    restore: (id: string) => setWorkoutIgnored(id, false),
    setPrimary: (key: string, id: string) => setClusterPrimary(key, id),
    unmerge: (key: string) => setClusterUnmerged(key, true),
    refresh: () => void load(),
  }
}
