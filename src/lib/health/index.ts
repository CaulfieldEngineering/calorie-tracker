import { Capacitor, registerPlugin } from '@capacitor/core'

/**
 * Apple Health wrapper.
 *
 * Single entry point the rest of the app uses for HealthKit. It talks to the
 * native `HealthPlugin` (ios/App/App/HealthPlugin.swift) when running inside
 * the iOS shell, and **no-ops on web** — every method returns a safe default
 * off-device so the browser build never breaks. See
 * docs/APPLE_HEALTH_INTEGRATION.md.
 *
 * Error policy:
 *  - off-device (web / PWA): silent safe defaults, never throws.
 *  - on-device: data + auth calls let native errors propagate so the sync
 *    engine can record them in HealthSyncLog. isAvailable() and getWriteStatus()
 *    stay defensive so app/settings render is never blocked.
 */

export type WriteMetric = 'dietaryEnergy' | 'protein' | 'carbs' | 'fat' | 'water'
export type ReadMetric = 'weight' | 'activeEnergy' | 'basalEnergy' | 'water'
export type HealthAuthStatus = 'granted' | 'denied' | 'notDetermined'

/** One meal to push to Apple Health. `id` is the CT entry id (idempotency). */
export interface NutritionSample {
  id: string
  date: string // ISO 8601
  calories?: number
  protein?: number
  carbs?: number
  fat?: number
  /**
   * Content fingerprint of the entry (see nutrition-sync `entryContentHash`).
   * Stored in HealthKit metadata so a later reconcile can tell "already
   * written and unchanged" from "edited since we wrote it" without re-reading
   * every macro value back out.
   */
  hash?: string
}

/** Outcome of one `reconcileNutrition` call, in entries (not HK objects). */
export interface ReconcileResult {
  written: number
  deleted: number
  unchanged: number
}

export interface WeightSample {
  uuid: string // HealthKit sample UUID — upsert key
  date: string // ISO 8601
  kg: number
  source?: string
}

/** Water drunk. `uuid` is the HealthKit sample's own id. */
export interface WaterSample { uuid: string; date: string; ml: number; source?: string }

export interface EnergyDay {
  day: string // YYYY-MM-DD (device local)
  kcal: number
}

export interface EnergyResult {
  active: EnergyDay[]
  basal: EnergyDay[]
}

/** A discrete HKWorkout with its attributed active energy. */
export interface WorkoutSample {
  id: string
  startAt: string // ISO
  endAt: string // ISO
  activityName: string
  durationMin: number
  activeKcal: number
  sourceApp?: string
}

export interface HealthDiagnostics {
  /** Running inside the native iOS shell (vs browser/PWA). */
  native: boolean
  /** The native HealthPlugin answered — i.e. it's compiled into this build. */
  pluginResponds: boolean
  /** HealthKit is available on the device. */
  available: boolean
  /** Raw bridge error when pluginResponds is false. */
  error: string | null
}

export const WRITE_METRICS: WriteMetric[] = ['dietaryEnergy', 'protein', 'carbs', 'fat', 'water']
export const READ_METRICS: ReadMetric[] = ['weight', 'activeEnergy', 'basalEnergy', 'water']

/**
 * Authorization scope version. **Bump this whenever READ_METRICS or
 * WRITE_METRICS changes** (i.e. we start requesting a new HealthKit type).
 *
 * Each user stores the version they last authorized (`health.authScopeVersion`).
 * When it trails SCOPE_VERSION, the HealthPanel re-runs `requestAuthorization`
 * once so iOS prompts for the NEW scope — otherwise already-connected users are
 * stranded on their old grant set (this is exactly why the user's Apple Watch run
 * never itemized: `workoutType` read was added but never re-requested).
 * HealthKit only surfaces *undetermined* types, so already-granted users see
 * nothing. See docs/HEALTH_SCOPE_VERSIONING.md.
 *
 *   v1 — weight + activeEnergy + basalEnergy read; nutrition write (original)
 *   v2 — added workoutType read (Diary Activity itemization)
 *   v3 — added READ on the four dietary types. The sync engine has to see the
 *        nutrition samples it previously wrote in order to reconcile a day
 *        (skip unchanged meals, remove deleted ones); write permission alone
 *        does not let a query return them.
 *   v4 - added water, read and write
 */
export const SCOPE_VERSION = 4

interface HealthNative {
  isAvailable(): Promise<{ available: boolean }>
  requestAuthorization(opts: { read: string[]; write: string[] }): Promise<{ granted: boolean }>
  getAuthStatus(opts: { write: string[] }): Promise<{ write: Record<string, HealthAuthStatus> }>
  writeNutrition(opts: { samples: NutritionSample[] }): Promise<{ written: number }>
  reconcileNutrition(opts: {
    start: string
    end: string
    samples: NutritionSample[]
  }): Promise<ReconcileResult>
  readWater(opts: { start: string; end: string }): Promise<{ samples: WaterSample[] }>
  reconcileWater(opts: { start: string; end: string; samples: { id: string; date: string; ml: number }[] }): Promise<ReconcileResult>
  readWeight(opts: { start?: string; end?: string }): Promise<{ samples: WeightSample[] }>
  readEnergy(opts: { start?: string; end?: string }): Promise<EnergyResult>
  readWorkouts(opts: { start?: string; end?: string }): Promise<{ workouts: WorkoutSample[] }>
}

/** Web fallback. Never reached in normal flow (calls are gated by isNative)
 *  but registered so a stray call off-device resolves instead of throwing. */
const webStub: HealthNative = {
  async isAvailable() { return { available: false } },
  async requestAuthorization() { return { granted: false } },
  async getAuthStatus() { return { write: {} } },
  async writeNutrition() { return { written: 0 } },
  async reconcileNutrition() { return { written: 0, deleted: 0, unchanged: 0 } },
  async readWater() { return { samples: [] } },
  async reconcileWater() { return { written: 0, deleted: 0, unchanged: 0 } },
  async readWeight() { return { samples: [] } },
  async readEnergy() { return { active: [], basal: [] } },
  async readWorkouts() { return { workouts: [] } },
}

const Native = registerPlugin<HealthNative>('Health', { web: () => webStub })

function isNative(): boolean {
  return Capacitor.isNativePlatform()
}

function defaultWriteStatus(): Record<WriteMetric, HealthAuthStatus> {
  return Object.fromEntries(WRITE_METRICS.map((m) => [m, 'notDetermined'])) as Record<
    WriteMetric,
    HealthAuthStatus
  >
}

/**
 * True when a rejection means "this native shell predates the method", rather
 * than "the operation failed".
 *
 * This matters because the two runtimes update independently: the web bundle
 * ships instantly via Vercel, while the native shell only changes when the user
 * reinstalls the IPA. So a brand-new JS bundle routinely runs against an older
 * shell, and Capacitor answers a call to a method that shell doesn't have by
 * rejecting with "not implemented". Callers use this to degrade deliberately
 * instead of reporting a spurious sync failure.
 */
export function isUnimplementedError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? '')
  // Two distinct phrasings matter here: the web/unimplemented path says "not
  // implemented", while the iOS bridge rejects a call to a method the
  // installed build doesn't list with "<plugin> does not have a method ...".
  // Missing the second one would report a stale shell as a genuine failure.
  return /not implemented|unimplemented|does not have a method|method not found/i.test(msg)
}

export const health = {
  /** True only inside the iOS shell on a device where HealthKit exists. */
  async isAvailable(): Promise<boolean> {
    if (!isNative()) return false
    try {
      return (await Native.isAvailable()).available
    } catch {
      return false
    }
  },

  /**
   * Request the fixed read + write metric sets. Shows the system sheet.
   *
   * The write metrics are requested for reading too: reconciling a day means
   * asking HealthKit what nutrition is already there before deciding what to
   * add or remove, and a type the app can only write is not visible to a query.
   */
  async requestAuthorization(): Promise<{ granted: boolean }> {
    if (!isNative()) return { granted: false }
    return Native.requestAuthorization({
      read: [...READ_METRICS, ...WRITE_METRICS],
      write: WRITE_METRICS,
    })
  },

  /** Per-metric write-permission status (iOS only exposes write status). */
  async getWriteStatus(): Promise<Record<WriteMetric, HealthAuthStatus>> {
    if (!isNative()) return defaultWriteStatus()
    try {
      const res = await Native.getAuthStatus({ write: WRITE_METRICS })
      return { ...defaultWriteStatus(), ...(res.write as Record<WriteMetric, HealthAuthStatus>) }
    } catch {
      return defaultWriteStatus()
    }
  },

  /** Push meals to Apple Health. No-op (written: 0) off-device or when empty. */
  async writeNutrition(samples: NutritionSample[]): Promise<{ written: number }> {
    if (!isNative() || samples.length === 0) return { written: 0 }
    return Native.writeNutrition({ samples })
  },

  /**
   * Make `[start, end]` in Apple Health exactly match `samples` — writing new
   * meals, rewriting edited ones, and removing meals deleted in the app. This
   * is the one call the sync engine uses; unlike writeNutrition it is
   * idempotent, so running it twice changes nothing the second time.
   *
   * Errors propagate (including the "not implemented" rejection from a native
   * shell older than this method — see `isUnimplementedError`), because the
   * sync engine needs to distinguish a stale shell from a real failure.
   */
  async reconcileNutrition(
    start: Date,
    end: Date,
    samples: NutritionSample[],
  ): Promise<ReconcileResult> {
    if (!isNative()) return { written: 0, deleted: 0, unchanged: 0 }
    return Native.reconcileNutrition({
      start: start.toISOString(),
      end: end.toISOString(),
      samples,
    })
  },

  /** Water other apps and devices recorded; what this app wrote is left out. */
  async readWater(start: Date, end: Date): Promise<WaterSample[]> {
    if (!isNative()) return []
    return (await Native.readWater({ start: start.toISOString(), end: end.toISOString() })).samples
  },

  /** Makes the water this app wrote in the span match `samples`, each once. */
  async reconcileWater(start: Date, end: Date, samples: { id: string; date: string; ml: number }[]): Promise<ReconcileResult> {
    if (!isNative()) return { written: 0, deleted: 0, unchanged: 0 }
    return Native.reconcileWater({ start: start.toISOString(), end: end.toISOString(), samples })
  },

  /** Read body-mass samples since `since` (inclusive) up to `until` (now). */
  async readWeight(since: Date, until?: Date): Promise<WeightSample[]> {
    if (!isNative()) return []
    const res = await Native.readWeight({ start: since.toISOString(), end: until?.toISOString() })
    return res.samples
  },

  /** Read day-bucketed active + basal energy between `since` and `until`. */
  async readEnergy(since: Date, until?: Date): Promise<EnergyResult> {
    if (!isNative()) return { active: [], basal: [] }
    return Native.readEnergy({ start: since.toISOString(), end: until?.toISOString() })
  },

  /**
   * Read discrete HKWorkout samples (with attributed active energy) in range.
   * Defensive by design: workouts are a supplementary Out adjustment, so a
   * failure must degrade to "no workouts", never crash a caller. Critically,
   * native shells built before this method existed (< build 1.0.21) reject with
   * "not implemented" — which, if propagated, blanked the whole Energy Balance
   * card. Swallow to [] so the calorie card always renders.
   */
  async readWorkouts(since: Date, until?: Date): Promise<WorkoutSample[]> {
    if (!isNative()) return []
    try {
      const res = await Native.readWorkouts({ start: since.toISOString(), end: until?.toISOString() })
      return res.workouts
    } catch {
      return []
    }
  },

  /**
   * Non-swallowing diagnostic for the Settings status panel. Unlike
   * isAvailable() (which returns false on any error), this surfaces WHY:
   *  - native:false        → running in the browser/PWA (no HealthKit)
   *  - pluginResponds:false → native shell is missing the HealthPlugin (the
   *                           installed app build predates it → reinstall)
   *  - available:false      → plugin present but HealthKit unavailable (e.g. iPad)
   * The `error` is the raw bridge error (e.g. "Health plugin is not implemented").
   */
  async diagnose(): Promise<HealthDiagnostics> {
    if (!isNative()) return { native: false, pluginResponds: false, available: false, error: null }
    try {
      const res = await Native.isAvailable()
      return { native: true, pluginResponds: true, available: !!res?.available, error: null }
    } catch (e) {
      return {
        native: true,
        pluginResponds: false,
        available: false,
        error: e instanceof Error ? e.message : String(e),
      }
    }
  },

  /** kg → lb, for display (HealthKit stores canonical kg). */
  kgToLb(kg: number): number {
    return kg * 2.2046226218
  },
}
