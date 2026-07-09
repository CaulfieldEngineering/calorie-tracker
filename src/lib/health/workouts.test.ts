import { describe, it, expect } from 'vitest'
import {
  ambientActiveKcal,
  buildWorkoutModel,
  canonicalActivity,
  clusterKey,
  contributingActiveKcal,
  detectClusters,
  ignoredActiveKcal,
  pickPrimary,
  sourceRank,
  timeIoU,
  type Workout,
  type WorkoutDay,
  type WorkoutState,
} from './workouts'

const run: Workout = {
  id: 'run',
  startAt: '2026-07-05T07:23:00',
  endAt: '2026-07-05T07:55:00',
  activityName: 'Running',
  durationMin: 32,
  activeKcal: 245,
}
const strength: Workout = {
  id: 'str',
  startAt: '2026-07-05T12:15:00',
  endAt: '2026-07-05T13:00:00',
  activityName: 'Traditional Strength Training',
  durationMin: 45,
  activeKcal: 180,
}
const day: WorkoutDay = { workouts: [run, strength], totalActive: 505 } // 245 + 180 + 80 ambient

describe('ambientActiveKcal', () => {
  it('is total minus every workout', () => {
    expect(ambientActiveKcal(day)).toBe(80)
  })
  it('floors at 0 when workouts exceed the reported total', () => {
    expect(ambientActiveKcal({ workouts: [run], totalActive: 200 })).toBe(0)
  })
  it('is the whole total when there are no workouts', () => {
    expect(ambientActiveKcal({ workouts: [], totalActive: 120 })).toBe(120)
  })
})

describe('ignoredActiveKcal', () => {
  it('sums only the ignored workouts', () => {
    expect(ignoredActiveKcal(day.workouts, new Set(['run']))).toBe(245)
    expect(ignoredActiveKcal(day.workouts, new Set(['run', 'str']))).toBe(425)
    expect(ignoredActiveKcal(day.workouts, new Set())).toBe(0)
  })
})

describe('contributingActiveKcal', () => {
  it('equals total when nothing is ignored', () => {
    expect(contributingActiveKcal(day, new Set())).toBe(505)
  })
  it('drops by the ignored workout when one is ignored', () => {
    expect(contributingActiveKcal(day, new Set(['run']))).toBe(260) // 505 − 245
  })
  it('leaves only ambient when all workouts are ignored', () => {
    expect(contributingActiveKcal(day, new Set(['run', 'str']))).toBe(80)
  })
  it('floors at 0', () => {
    expect(contributingActiveKcal({ workouts: [run], totalActive: 100 }, new Set(['run']))).toBe(0)
  })
})

// ── Duplicate detection + cluster model ───────────────────────────────────────

const runAW: Workout = {
  id: 'aw',
  startAt: '2026-07-05T07:23:00',
  endAt: '2026-07-05T07:55:00',
  activityName: 'Running',
  durationMin: 32,
  activeKcal: 245,
  sourceApp: 'Apple Watch',
}
const runStrava: Workout = {
  id: 'st',
  startAt: '2026-07-05T07:25:00',
  endAt: '2026-07-05T07:57:00',
  activityName: 'Outdoor Run',
  durationMin: 32,
  activeKcal: 250,
  sourceApp: 'Strava',
}
const strengthAW: Workout = {
  id: 'str',
  startAt: '2026-07-05T12:15:00',
  endAt: '2026-07-05T13:00:00',
  activityName: 'Traditional Strength Training',
  durationMin: 45,
  activeKcal: 180,
  sourceApp: 'Apple Watch',
}
// Raw total double-counts the run (245 + 250) + strength 180 + ambient 80 = 755.
const dupDay: WorkoutDay = { workouts: [runAW, runStrava, strengthAW], totalActive: 755 }
const emptyState = (): WorkoutState => ({ userIgnored: new Set(), primaryOverride: {}, unmerged: new Set() })

describe('canonicalActivity', () => {
  it('maps compatible names together', () => {
    expect(canonicalActivity('Outdoor Run')).toBe('running')
    expect(canonicalActivity('Running')).toBe('running')
    expect(canonicalActivity('Traditional Strength Training')).toBe('strength')
    expect(canonicalActivity('Kitesurfing')).toBe('kitesurfing') // unknown → itself
  })
})

describe('timeIoU', () => {
  it('is high for overlapping windows, 0 for disjoint', () => {
    expect(timeIoU(runAW, runStrava)).toBeGreaterThan(0.5)
    expect(timeIoU(runAW, strengthAW)).toBe(0)
  })
})

describe('sourceRank', () => {
  it('ranks Apple Watch > device apps > generic > manual', () => {
    expect(sourceRank('Apple Watch')).toBe(0)
    expect(sourceRank('Strava')).toBe(1)
    expect(sourceRank('SomeApp')).toBe(2)
    expect(sourceRank('Manually added')).toBe(3)
  })
})

describe('detectClusters', () => {
  it('groups the cross-source run and leaves strength separate', () => {
    const clusters = detectClusters(dupDay.workouts)
    expect(clusters.length).toBe(2)
    const runCluster = clusters.find((c) => c.length > 1)
    expect(runCluster?.map((w) => w.id).sort()).toEqual(['aw', 'st'])
  })
  it('does NOT merge same-source workouts', () => {
    const sameSource = { ...runStrava, id: 'st2', sourceApp: 'Apple Watch' }
    const clusters = detectClusters([runAW, sameSource])
    expect(clusters.length).toBe(2)
  })
})

describe('pickPrimary', () => {
  it('prefers the higher-fidelity source (Apple Watch over Strava)', () => {
    expect(pickPrimary([runStrava, runAW]).id).toBe('aw')
  })
})

describe('buildWorkoutModel', () => {
  it('auto-ignores the duplicate and counts once', () => {
    const m = buildWorkoutModel(dupDay, emptyState())
    expect(m.clusters.length).toBe(2)
    const runCluster = m.clusters.find((c) => c.members.length > 1)!
    expect(runCluster.primary.id).toBe('aw')
    expect(runCluster.duplicates.map((d) => d.id)).toEqual(['st'])
    expect(m.ignoredReason['st']).toBe('duplicate')
    expect(m.contributing).toBe(505) // 755 − 250 (Strava dup)
    expect(m.ambient).toBe(80)
  })

  it('honors a manual primary override (count Strava instead)', () => {
    const state = emptyState()
    state.primaryOverride[clusterKey([runAW, runStrava])] = 'st'
    const m = buildWorkoutModel(dupDay, state)
    const runCluster = m.clusters.find((c) => c.members.length > 1)!
    expect(runCluster.primary.id).toBe('st')
    expect(m.ignoredReason['aw']).toBe('duplicate')
    expect(m.contributing).toBe(510) // 755 − 245 (AW now the dup)
  })

  it('un-merges a cluster into separate counted workouts', () => {
    const state = emptyState()
    state.unmerged.add(clusterKey([runAW, runStrava]))
    const m = buildWorkoutModel(dupDay, state)
    expect(m.clusters.length).toBe(3) // run split back into two
    expect(Object.keys(m.ignoredReason)).toHaveLength(0)
    expect(m.contributing).toBe(755) // nothing ignored
  })

  it('user-ignoring the primary zeroes the cluster contribution', () => {
    const state = emptyState()
    state.userIgnored.add('aw')
    const m = buildWorkoutModel(dupDay, state)
    expect(m.ignoredReason['aw']).toBe('user')
    expect(m.ignoredReason['st']).toBe('duplicate')
    expect(m.contributing).toBe(260) // 755 − 250 − 245
  })
})
