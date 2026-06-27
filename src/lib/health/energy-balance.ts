/**
 * Energy-balance math — the heart of the dashboard card.
 *
 * Energy In (consumed) − Energy Out (active + basal burned) = Net. The card
 * colour-codes Net against the user's daily goal. Pure + tested so the UI
 * can stay dumb and Joe can tune thresholds with live feedback without
 * touching React.
 *
 * Note on basal vs active (Joe has no wearable): HealthKit emits
 * basalEnergyBurned automatically from the Health profile (age/sex/height/
 * weight), so Out is meaningful even when active is 0. The card surfaces the
 * split and labels active honestly; the math here just sums them.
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

// Tunable thresholds (kcal). Joe will refine these with live feedback.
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
