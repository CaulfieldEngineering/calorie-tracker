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

/**
 * Deterministic demo day with a planted duplicate: the morning run is recorded
 * by BOTH Apple Watch (245) and Strava (250) — the same run double-counted, as
 * HealthKit's raw ActiveEnergyBurned sum does. Plus strength (180) and 80
 * ambient → 755 raw total. After de-dup (Strava auto-ignored) the counted active
 * is 505 = 245 (run) + 180 (strength) + 80 (ambient).
 */
export function demoWorkoutDay(): WorkoutDay {
  const today = localDate()
  const iso = (h: number, m: number) =>
    `${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`
  return {
    workouts: [
      {
        id: 'demo-run-aw',
        startAt: iso(7, 23),
        endAt: iso(7, 55),
        activityName: 'Running',
        durationMin: 32,
        activeKcal: 245,
        sourceApp: 'Apple Watch',
      },
      {
        id: 'demo-run-strava',
        startAt: iso(7, 25),
        endAt: iso(7, 57),
        activityName: 'Outdoor Run',
        durationMin: 32,
        activeKcal: 250,
        sourceApp: 'Strava',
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
    totalActive: 755,
  }
}

// ── Duplicate detection + clustering ──────────────────────────────────────────

/** Compatibility map so "Running" ≈ "Outdoor Run", "Cycling" ≈ "Ride", etc.
 *  Names not in the map map to themselves (so unknowns only cluster with the
 *  identical name). */
const ACTIVITY_ALIASES: Record<string, string> = {
  running: 'running', run: 'running', 'outdoor run': 'running', 'indoor run': 'running',
  'trail run': 'running', treadmill: 'running',
  walking: 'walking', walk: 'walking', 'outdoor walk': 'walking', 'indoor walk': 'walking',
  cycling: 'cycling', cycle: 'cycling', ride: 'cycling', biking: 'cycling', bike: 'cycling',
  'outdoor cycle': 'cycling', 'indoor cycle': 'cycling',
  'traditional strength training': 'strength', 'functional strength training': 'strength',
  'strength training': 'strength', strength: 'strength', 'weight training': 'strength', weights: 'strength',
  swimming: 'swimming', swim: 'swimming', 'pool swim': 'swimming', 'open water swim': 'swimming',
  hiit: 'hiit', 'high intensity interval training': 'hiit',
  yoga: 'yoga', hiking: 'hiking', hike: 'hiking', rowing: 'rowing', row: 'rowing', elliptical: 'elliptical',
}

export function canonicalActivity(name: string): string {
  const k = (name || '').toLowerCase().trim()
  return ACTIVITY_ALIASES[k] ?? k
}

/** Intersection-over-union of the two [start,end] time windows (0..1). */
export function timeIoU(a: Workout, b: Workout): number {
  const as_ = +new Date(a.startAt)
  const ae = +new Date(a.endAt)
  const bs = +new Date(b.startAt)
  const be = +new Date(b.endAt)
  if (!(ae > as_) || !(be > bs)) return 0
  const inter = Math.max(0, Math.min(ae, be) - Math.max(as_, bs))
  const union = Math.max(ae, be) - Math.min(as_, bs)
  return union > 0 ? inter / union : 0
}

// Source priority — lower rank = higher fidelity → preferred as the counted
// "primary". Hardcoded (no Settings editor in v1). Documented order:
//   0 Apple Watch / Apple Health native
//   1 dedicated fitness devices/apps
//   2 generic third-party
//   3 manual entry
const FITNESS_DEVICE_HINTS = [
  'strava', 'nike run', 'nike', 'peloton', 'garmin', 'whoop', 'zwift', 'wahoo', 'coros', 'polar', 'fitbit',
]
export function sourceRank(sourceApp?: string): number {
  const s = (sourceApp || '').toLowerCase()
  if (s.includes('apple watch') || s.includes('com.apple.health') || s.includes('apple health')) return 0
  if (FITNESS_DEVICE_HINTS.some((d) => s.includes(d))) return 1
  if (s.includes('manual') || s.includes('added')) return 3
  return 2
}

const IOU_THRESHOLD = 0.5

/** Duplicates iff compatible activity, ≥50% time overlap, and DIFFERENT source
 *  (a same-source repeat is more likely a real second session). */
function isDuplicatePair(a: Workout, b: Workout): boolean {
  return (
    canonicalActivity(a.activityName) === canonicalActivity(b.activityName) &&
    (a.sourceApp ?? '') !== (b.sourceApp ?? '') &&
    timeIoU(a, b) >= IOU_THRESHOLD
  )
}

/** Union-find clustering. Returns member arrays (singletons included). */
export function detectClusters(workouts: Workout[]): Workout[][] {
  const n = workouts.length
  const parent = Array.from({ length: n }, (_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (isDuplicatePair(workouts[i], workouts[j])) parent[find(i)] = find(j)
    }
  }
  const groups = new Map<number, Workout[]>()
  for (let i = 0; i < n; i++) {
    const r = find(i)
    const g = groups.get(r) ?? []
    g.push(workouts[i])
    groups.set(r, g)
  }
  return [...groups.values()]
}

/** Stable id for a cluster (sorted member ids). */
export function clusterKey(members: Workout[]): string {
  return members.map((m) => m.id).sort().join('|')
}

/** The counted member: lowest source rank, then most kcal, longest, then id. */
export function pickPrimary(members: Workout[]): Workout {
  return [...members].sort(
    (a, b) =>
      sourceRank(a.sourceApp) - sourceRank(b.sourceApp) ||
      b.activeKcal - a.activeKcal ||
      b.durationMin - a.durationMin ||
      a.id.localeCompare(b.id),
  )[0]
}

// ── Model (clusters + effective ignore/contributing) ──────────────────────────

export type IgnoredReason = 'duplicate' | 'user'

export interface WorkoutState {
  userIgnored: Set<string>
  /** clusterKey → chosen primary workout id (manual override). */
  primaryOverride: Record<string, string>
  /** clusterKeys the user chose to "treat as separate". */
  unmerged: Set<string>
}

export interface Cluster {
  key: string
  members: Workout[]
  /** The counted workout. */
  primary: Workout
  /** Auto-ignored same-activity duplicates from other sources ("also seen"). */
  duplicates: Workout[]
  /** User swiped the (whole) cluster to ignore. */
  userIgnored: boolean
}

export interface WorkoutModel {
  /** Ordered by primary start time. Singletons are clusters with no duplicates. */
  clusters: Cluster[]
  ambient: number
  /** Active counting toward Out = total − (duplicates + user-ignored). */
  contributing: number
  /** id → why it's excluded, for the Ignored view. */
  ignoredReason: Record<string, IgnoredReason>
}

export function buildWorkoutModel(day: WorkoutDay, state: WorkoutState): WorkoutModel {
  // Detect, then explode any user-unmerged cluster into singletons.
  const groups: Workout[][] = []
  for (const g of detectClusters(day.workouts)) {
    if (g.length > 1 && state.unmerged.has(clusterKey(g))) {
      for (const w of g) groups.push([w])
    } else {
      groups.push(g)
    }
  }

  const ignoredReason: Record<string, IgnoredReason> = {}
  const clusters: Cluster[] = groups.map((members) => {
    const key = clusterKey(members)
    let primary: Workout
    if (members.length > 1) {
      const override = state.primaryOverride[key]
      primary = (override ? members.find((m) => m.id === override) : undefined) ?? pickPrimary(members)
    } else {
      primary = members[0]
    }
    const duplicates = members.filter((m) => m.id !== primary.id)
    for (const d of duplicates) ignoredReason[d.id] = 'duplicate'
    const userIgnored = state.userIgnored.has(primary.id)
    if (userIgnored) ignoredReason[primary.id] = 'user'
    return { key, members, primary, duplicates, userIgnored }
  })
  clusters.sort((a, b) => +new Date(a.primary.startAt) - +new Date(b.primary.startAt))

  const ignoredActive = day.workouts.reduce(
    (s, w) => (ignoredReason[w.id] ? s + w.activeKcal : s),
    0,
  )
  return {
    clusters,
    ambient: ambientActiveKcal(day),
    contributing: Math.max(0, Math.round(day.totalActive - ignoredActive)),
    ignoredReason,
  }
}

// ── Manual-override state (localStorage; migrates to HealthWorkouts later) ─────

const PRIMARY_KEY = 'health.workoutPrimary.v1'
const UNMERGED_KEY = 'health.workoutUnmerged.v1'

function getPrimaryOverride(): Record<string, string> {
  try {
    const raw = localStorage.getItem(PRIMARY_KEY)
    const obj = raw ? (JSON.parse(raw) as unknown) : null
    return obj && typeof obj === 'object' ? (obj as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function getUnmerged(): Set<string> {
  try {
    const raw = localStorage.getItem(UNMERGED_KEY)
    const arr = raw ? (JSON.parse(raw) as unknown) : null
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

export function loadWorkoutState(): WorkoutState {
  return { userIgnored: getIgnoredWorkoutIds(), primaryOverride: getPrimaryOverride(), unmerged: getUnmerged() }
}

function fireWorkoutsChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent(WORKOUTS_CHANGED_EVENT))
  } catch {
    // SSR/test
  }
}

/** Pick which source in a cluster is counted. */
export function setClusterPrimary(key: string, workoutId: string): void {
  try {
    const map = getPrimaryOverride()
    map[key] = workoutId
    localStorage.setItem(PRIMARY_KEY, JSON.stringify(map))
  } catch {
    // best-effort
  }
  fireWorkoutsChanged()
}

/** Break a cluster: all members become individual, all counted. */
export function setClusterUnmerged(key: string, unmerged: boolean): void {
  try {
    const set = getUnmerged()
    if (unmerged) set.add(key)
    else set.delete(key)
    localStorage.setItem(UNMERGED_KEY, JSON.stringify([...set]))
  } catch {
    // best-effort
  }
  fireWorkoutsChanged()
}
