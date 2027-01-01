/**
 * Energy-balance math — the heart of the dashboard card.
 *
 * Energy In (consumed) − Energy Out (active + basal burned) = Net. The card
 * colour-codes Net against the user's daily goal. Pure + tested so the UI
 * can stay dumb and the user can tune thresholds with live feedback without
 * touching React.
 *
 * Note on basal vs active (the user has no wearable): contrary to a long-standing
 * misconception, HealthKit does NOT derive basalEnergyBurned from the Health
 * profile without an Apple Watch — for a Whoop/no-watch user, Apple Health has
 * no basal at all. So the app computes basal itself via Mifflin-St Jeor from
 * the Settings profile (see `bmr-calculator.ts` + `useEnergyData.ts`); Apple
 * Health contributes only *active* energy and weight. The math here just sums
 * whatever active + basal it's handed, and the card labels active honestly.
 */

export type EnergyGoalType = 'maintenance' | 'deficit' | 'surplus' | 'custom'

export interface EnergyGoal {
  type: EnergyGoalType
  /**
   * Magnitude in kcal/day for deficit/surplus (e.g. 500 → eat 500 under/over
   * what you burn). For 'custom' it's the signed net target (e.g. -300).
   * Ignored for 'maintenance'.
   */
  kcal: number
}

export interface EnergyInput {
  consumed: number
  active: number
  basal: number
}

export type BalanceTone = 'emerald' | 'amber' | 'rose'

export interface EnergyBalance {
  consumed: number
  active: number
  basal: number
  burned: number
  /** consumed − burned. Negative = deficit, positive = surplus. */
  net: number
  /** The net the goal is aiming for. */
  targetNet: number
  /** net − targetNet. Positive = ate more than the goal allows. */
  vsGoal: number
  /** Absolute description of net, independent of goal. */
  descriptor: 'deficit' | 'surplus' | 'balanced'
  /** How today is tracking toward the goal. */
  goalState: 'on_track' | 'approaching' | 'off_track'
  tone: BalanceTone
}

// Tunable thresholds (kcal). the user will refine these with live feedback.
export const BALANCED_TOL = 75 // |net| under this reads as "balanced"
export const ON_TRACK_TOL = 150 // within this of the goal counts as on track
export const APPROACHING_TOL = 400 // beyond this is off track

/** The net energy balance the goal targets. */
export function targetNet(goal: EnergyGoal): number {
  switch (goal.type) {
    case 'maintenance':
      return 0
    case 'deficit':
      return -Math.abs(goal.kcal)
    case 'surplus':
      return Math.abs(goal.kcal)
    case 'custom':
      return goal.kcal
  }
}

/**
 * Classify a net value against the goal into a tracking state + tone. Shared
 * by the single-day card and the period averages so both colour identically.
 */
export function classifyNet(
  net: number,
  goal: EnergyGoal,
): { goalState: EnergyBalance['goalState']; tone: BalanceTone } {
  const tgt = targetNet(goal)
  let goalState: EnergyBalance['goalState']
  if (goal.type === 'maintenance') {
    // Off in EITHER direction misses maintenance.
    const off = Math.abs(net)
    goalState = off <= ON_TRACK_TOL ? 'on_track' : off <= APPROACHING_TOL ? 'approaching' : 'off_track'
  } else {
    // Surplus goals want net >= target (higher is better); deficit / negative
    // custom goals want net <= target (lower is better). signedShortfall > 0
    // means "off in the unfavourable direction".
    const higherIsBetter = tgt > 0
    const signedShortfall = higherIsBetter ? tgt - net : net - tgt
    goalState =
      signedShortfall <= ON_TRACK_TOL
        ? 'on_track'
        : signedShortfall <= APPROACHING_TOL
          ? 'approaching'
          : 'off_track'
  }
  const tone: BalanceTone =
    goalState === 'on_track' ? 'emerald' : goalState === 'approaching' ? 'amber' : 'rose'
  return { goalState, tone }
}

export function evaluateEnergyBalance(input: EnergyInput, goal: EnergyGoal): EnergyBalance {
  const active = Math.round(input.active)
  const basal = Math.round(input.basal)
  const consumed = Math.round(input.consumed)
  const burned = active + basal
  const net = consumed - burned
  const tgt = targetNet(goal)
  const vsGoal = net - tgt

  const descriptor: EnergyBalance['descriptor'] =
    net > BALANCED_TOL ? 'surplus' : net < -BALANCED_TOL ? 'deficit' : 'balanced'

  const { goalState, tone } = classifyNet(net, goal)

  return { consumed, active, basal, burned, net, targetNet: tgt, vsGoal, descriptor, goalState, tone }
}

/** Short human label for a goal, e.g. "500 kcal deficit". */
export function formatGoal(goal: EnergyGoal): string {
  switch (goal.type) {
    case 'maintenance':
      return 'Maintenance'
    case 'deficit':
      return `${Math.abs(goal.kcal)} kcal deficit`
    case 'surplus':
      return `${Math.abs(goal.kcal)} kcal surplus`
    case 'custom':
      return `Custom (${goal.kcal >= 0 ? '+' : ''}${goal.kcal} net)`
  }
}

/**
 * One day's energy. `basal` is the profile-derived BMR; `active` is Apple
 * Health active energy (0 without a wearable). Both are null only when the
 * profile is incomplete (no computable BMR) — such days are excluded from
 * averages rather than zero-padded.
 */
export interface DailyEnergy {
  day: string // YYYY-MM-DD local
  consumed: number
  protein: number
  carbs: number
  fat: number
  active: number | null
  basal: number | null
}

/** Balance for a single day, or null if that day has no energy data. */
export function dailyBalance(d: DailyEnergy, goal: EnergyGoal): EnergyBalance | null {
  if (d.active == null || d.basal == null) return null
  return evaluateEnergyBalance({ consumed: d.consumed, active: d.active, basal: d.basal }, goal)
}

export interface AverageBalance {
  windowDays: number
  /** Days with at least one food entry (consumed > 0). */
  loggedDays: number
  /** Days with computable energy (BMR available → profile complete). */
  energyDays: number
  /** Days with BOTH — the basis for avgNet. */
  netDays: number
  avgConsumed: number | null
  avgBurned: number | null
  /** Out itemization: avg basal (BMR) and avg active (Apple Health) over the
   *  energy days. avgBasal + avgActive ≈ avgBurned. */
  avgBasal: number | null
  avgActive: number | null
  avgNet: number | null
  avgProtein: number | null
  avgCarbs: number | null
  avgFat: number | null
  /** True if any day in the window had active energy > 0 (i.e. a wearable
   *  contributed); false → Out is basal-only. */
  hasActive: boolean
  targetNet: number
  goalState: EnergyBalance['goalState'] | null
  tone: BalanceTone | null
  /** Weight change across the window in kg (last − first), or null if <2 readings. */
  weightDeltaKg: number | null
}

/**
 * Average In/Out/Net over a set of days.
 *  - avgConsumed: mean over days that were logged (consumed > 0).
 *  - avgBurned: mean over days with energy data.
 *  - avgNet: mean of per-day net over days that have BOTH (so a forgot-to-log
 *    day or a sync-gap day can't skew the deficit). `netDays` reports the
 *    sample size for an honest "based on X of N days" note.
 */
export function averageBalance(
  days: DailyEnergy[],
  weightSeriesKg: number[],
  goal: EnergyGoal,
): AverageBalance {
  const logged = days.filter((d) => d.consumed > 0)
  const withEnergy = days.filter((d) => d.active != null && d.basal != null)
  const withBoth = days.filter((d) => d.consumed > 0 && d.active != null && d.basal != null)

  const mean = (arr: number[]): number | null =>
    arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null

  const avgConsumed = mean(logged.map((d) => d.consumed))
  const avgBurned = mean(withEnergy.map((d) => (d.active as number) + (d.basal as number)))
  const avgBasal = mean(withEnergy.map((d) => d.basal as number))
  const avgActive = mean(withEnergy.map((d) => d.active as number))
  const avgNet = mean(withBoth.map((d) => d.consumed - ((d.active as number) + (d.basal as number))))
  const avgProtein = mean(logged.map((d) => d.protein))
  const avgCarbs = mean(logged.map((d) => d.carbs))
  const avgFat = mean(logged.map((d) => d.fat))
  const hasActive = days.some((d) => (d.active ?? 0) > 0)

  const cls = avgNet != null ? classifyNet(avgNet, goal) : null
  const weightDeltaKg =
    weightSeriesKg.length >= 2
      ? Math.round((weightSeriesKg[weightSeriesKg.length - 1] - weightSeriesKg[0]) * 10) / 10
      : null

  return {
    windowDays: days.length,
    loggedDays: logged.length,
    energyDays: withEnergy.length,
    netDays: withBoth.length,
    avgConsumed,
    avgBurned,
    avgBasal,
    avgActive,
    avgNet,
    avgProtein,
    avgCarbs,
    avgFat,
    hasActive,
    targetNet: targetNet(goal),
    goalState: cls?.goalState ?? null,
    tone: cls?.tone ?? null,
    weightDeltaKg,
  }
}

/** One-line status phrase for the card badge. */
export function statusLabel(balance: EnergyBalance, goal: EnergyGoal): string {
  if (goal.type === 'maintenance') {
    if (balance.goalState === 'on_track') return 'At maintenance'
    return balance.descriptor === 'surplus' ? 'Over maintenance' : 'Under maintenance'
  }
  switch (balance.goalState) {
    case 'on_track':
      return 'On track'
    case 'approaching':
      return 'Approaching goal'
    case 'off_track':
      return balance.vsGoal > 0 ? 'Over goal' : 'Short of goal'
  }
}
