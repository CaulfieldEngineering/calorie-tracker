import { localDate } from '../time'

/**
 * Workouts contributing to Active energy, and the ignore/restore state.
 *
 * A day's total Apple Health ActiveEnergyBurned = ambient (background movement)
 * + the sum of discrete HKWorkout samples. The Diary Activity section lists the
 * discrete workouts and lets you ignore individual ones; ignoring subtracts that
 * workout's kcal from the Energy Balance card's Out. Ambient is bucketed (not a
 * discrete thing) so it's shown but not individually ignorable in v1.
 *
 * Ignore state is per-workout (by HealthKit UUID). It persists in localStorage
 * for now; when the Phase-4 sync + `HealthWorkouts` table land it moves to
 * `HealthWorkouts.ignored` (see scripts/migrations/2026-07-05-health-workouts.sql).
 */

export interface Workout {
  id: string // HealthKit workout UUID
  startAt: string // ISO
  endAt: string // ISO
  activityName: string // e.g. "Running", "Traditional Strength Training"
  durationMin: number
  activeKcal: number
  sourceApp?: string // e.g. "Apple Watch", "Strava"
}

export interface WorkoutDay {
  workouts: Workout[]
  /** Today's total ActiveEnergyBurned (ambient + all workouts). */
  totalActive: number
}

// ── Pure aggregation ─────────────────────────────────────────────────────────

/** Sum of the active kcal of the ignored workouts. */
export function ignoredActiveKcal(workouts: Workout[], ignored: Set<string>): number {
  return workouts.reduce((s, w) => (ignored.has(w.id) ? s + w.activeKcal : s), 0)
}

/** Ambient = total − every workout (ignored or not), floored at 0. Ambient is
 *  background movement not attributed to a discrete workout. */
export function ambientActiveKcal(day: WorkoutDay): number {
  const workoutSum = day.workouts.reduce((s, w) => s + w.activeKcal, 0)
  return Math.max(0, Math.round(day.totalActive - workoutSum))
}

/** Active that counts toward Out = total − ignored workouts (= ambient +
 *  non-ignored workouts). Floored at 0. */
export function contributingActiveKcal(day: WorkoutDay, ignored: Set<string>): number {
  return Math.max(0, Math.round(day.totalActive - ignoredActiveKcal(day.workouts, ignored)))
}

// ── Ignore state (localStorage; migrates to HealthWorkouts.ignored later) ─────

const IGNORED_KEY = 'health.ignoredWorkouts.v1'
export const WORKOUTS_CHANGED_EVENT = 'ct:workouts-changed'

export function getIgnoredWorkoutIds(): Set<string> {
  try {
    const raw = localStorage.getItem(IGNORED_KEY)
    if (!raw) return new Set()
    const arr = JSON.parse(raw) as unknown
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

export function setWorkoutIgnored(id: string, ignored: boolean): void {
  try {
    const set = getIgnoredWorkoutIds()
    if (ignored) set.add(id)
    else set.delete(id)
    localStorage.setItem(IGNORED_KEY, JSON.stringify([...set]))
  } catch {
    // best-effort
  }
  try {
    window.dispatchEvent(new CustomEvent(WORKOUTS_CHANGED_EVENT))
  } catch {
    // SSR/test
  }
}

// ── Demo (?workoutDemo=1) ─────────────────────────────────────────────────────

const DEMO_KEY = 'health.workoutDemo.v1'

/** Preview flag — like ?energyDemo=1 but seeds discrete workouts so the Activity
 *  section + swipe-to-ignore are reviewable on web. Sticky via localStorage. */
export function isWorkoutDemo(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get('workoutDemo')
    if (q === '1' || q === 'true') {
      localStorage.setItem(DEMO_KEY, '1')
      return true
    }
    if (q === '0' || q === 'false') {
      localStorage.removeItem(DEMO_KEY)
      return false
    }
    return localStorage.getItem(DEMO_KEY) === '1'
  } catch {
    return false
  }
}

/** Deterministic demo day: two workouts + 80 kcal ambient → 505 total active. */
export function demoWorkoutDay(): WorkoutDay {
  const today = localDate()
  const iso = (h: number, m: number) =>
    `${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`
  return {
    workouts: [
      {
        id: 'demo-run',
        startAt: iso(7, 23),
        endAt: iso(7, 55),
        activityName: 'Running',
        durationMin: 32,
        activeKcal: 245,
        sourceApp: 'Apple Watch',
      },
      {
        id: 'demo-strength',
        startAt: iso(12, 15),
        endAt: iso(13, 0),
        activityName: 'Traditional Strength Training',
        durationMin: 45,
        activeKcal: 180,
        sourceApp: 'Apple Watch',
      },
    ],
    totalActive: 505,
  }
}
