import type { FoodEntry, ToolResult } from '../types'
import type { NutritionSample } from './index'
import { entryLocalDate, localDate, localDayToUtcRange, parseEntryDateTime, shiftDateString } from '../time'

/**
 * Nutrition → Apple Health sync: the pure, testable core.
 *
 * The engine that drives this lives in `sync-engine.ts`; everything here is
 * side-effect free (bar the small localStorage helpers at the bottom) so the
 * interesting decisions — what changed, which days are affected, what a day
 * should look like in HealthKit — can be unit-tested without a device.
 *
 * ## Why day-at-a-time reconciliation
 *
 * The original sync was append-only: it pushed today's entries and tracked
 * nothing, so tapping Sync twice wrote every meal twice, edits piled a second
 * copy on top of the first, and deletions never propagated at all. Apple Health
 * has no "update this meal" primitive we can drive from a CT row id, so the
 * only representation that survives edits and deletes is a **set difference
 * over a date range**: here is everything the app believes about this day,
 * make HealthKit match it.
 *
 * A day is the right grain because it is the unit the user reasons about, the
 * unit the Diary and the Energy Balance card display, and small enough that
 * reconciling one is a couple of HealthKit queries.
 *
 * ## Why the content hash
 *
 * Reconciling naively would delete and rewrite every meal on every run, which
 * churns HealthKit sample UUIDs and makes the Health app's own edit history
 * noisy. Instead each written sample carries `ct_entry_id` + `ct_hash`; the
 * native side keeps anything whose id is still wanted and whose hash still
 * matches, and only rewrites what genuinely changed.
 *
 * The same hash, aggregated per day, lets us skip the native round trip
 * entirely for days that haven't changed since the last successful sync.
 */

/** Fields that, when changed, mean the HealthKit sample must be rewritten. */
type HashableEntry = Pick<
  FoodEntry,
  'Id' | 'DateTime' | 'Calories' | 'Protein_g' | 'Carbs_g' | 'Fat_g'
>

/** Round to 2dp so float noise doesn't churn the hash. */
function num(v: number | null | undefined): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0
  return Math.round(n * 100) / 100
}

/**
 * FNV-1a, hex. Not cryptographic — it only needs to be stable across runs and
 * cheap, since it rides along in HealthKit metadata on every sample.
 */
export function fnv1a(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * Fingerprint of the parts of an entry that reach Apple Health. Deliberately
 * excludes Title/Description/photos: rewording a meal shouldn't churn the
 * health record, because none of that text is written to HealthKit.
 */
export function entryContentHash(entry: HashableEntry): string {
  const instant = parseEntryDateTime(entry.DateTime)
  const time = Number.isNaN(instant.getTime()) ? 'invalid' : instant.toISOString()
  return fnv1a(
    [
      entry.Id ?? '',
      time,
      num(entry.Calories),
      num(entry.Protein_g),
      num(entry.Carbs_g),
      num(entry.Fat_g),
    ].join('|'),
  )
}

/**
 * Is there anything worth writing to Apple Health for this entry?
 *
 * Any positive macro counts. The previous implementation tested only calories
 * and protein, which silently dropped carb-only or fat-only entries.
 */
export function isPushable(entry: HashableEntry): boolean {
  return (
    num(entry.Calories) > 0 ||
    num(entry.Protein_g) > 0 ||
    num(entry.Carbs_g) > 0 ||
    num(entry.Fat_g) > 0
  )
}

/** Convert an entry to the sample shape the native plugin expects. */
export function entryToSample(entry: FoodEntry): NutritionSample | null {
  if (typeof entry.Id !== 'number' || !isPushable(entry)) return null
  const instant = parseEntryDateTime(entry.DateTime)
  if (Number.isNaN(instant.getTime())) return null
  return {
    id: String(entry.Id),
    date: instant.toISOString(),
    calories: num(entry.Calories) || undefined,
    protein: num(entry.Protein_g) || undefined,
    carbs: num(entry.Carbs_g) || undefined,
    fat: num(entry.Fat_g) || undefined,
    hash: entryContentHash(entry),
  }
}

/** Convert a day's entries to samples, dropping any that can't be written. */
export function entriesToSamples(entries: FoodEntry[]): NutritionSample[] {
  return entries
    .map(entryToSample)
    .filter((s): s is NutritionSample => s !== null)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * Fingerprint of a whole day's sample set, used to skip unchanged days. Order-
 * independent because `entriesToSamples` sorts by id.
 */
export function daySetHash(samples: NutritionSample[]): string {
  if (samples.length === 0) return 'empty'
  return fnv1a(samples.map((s) => `${s.id}:${s.hash ?? ''}`).join(','))
}

// ── Which days did a change touch? ──────────────────────────────────────────

/**
 * Local days affected by a set of entries. Both the before- and after-state
 * must be passed for an edit: re-timing a meal from Monday night to Tuesday
 * morning dirties *both* days — Monday must lose the sample and Tuesday gain
 * it, and looking only at the new state would leave a ghost meal on Monday.
 */
export function daysForEntries(
  entries: Array<FoodEntry | undefined | null>,
  offsetMinutes: number,
): string[] {
  const days = new Set<string>()
  for (const e of entries) {
    if (!e || typeof e.DateTime !== 'string') continue
    const day = entryLocalDate(e.DateTime, offsetMinutes)
    if (day) days.add(day)
  }
  return Array.from(days).sort()
}

/**
 * Days touched by a chat tool result. The AI is the main way entries get
 * created, and it runs server-side, so this is the client's only view of those
 * writes — it mirrors the tool shapes `seedCacheFromToolResult` already
 * handles, using each result's before/after snapshots.
 */
export function daysForToolResult(
  toolName: string,
  result: ToolResult,
  offsetMinutes: number,
): string[] {
  if (!result?.ok) return []
  const touched: Array<FoodEntry | undefined | null> = []
  switch (toolName) {
    case 'save_food_entry':
    case 'log_saved_meal':
    case 'update_food_entry':
      touched.push(result.entry, result.before)
      break
    case 'save_food_entries':
    case 'update_food_entries':
      touched.push(...(result.entries ?? []), ...(result.before_entries ?? []))
      break
    case 'delete_food_entry':
      touched.push(result.before)
      break
    case 'delete_food_entries':
      touched.push(...(result.before_many ?? []))
      break
    default:
      // Non-mutating or non-food tools (list_entries, devnote, web_search)
      // never change what Apple Health should contain.
      return []
  }
  return daysForEntries(touched, offsetMinutes)
}

/** Inclusive list of local days, oldest first, ending today. */
export function recentDays(count: number, today: string = localDate()): string[] {
  const days: string[] = []
  for (let i = count - 1; i >= 0; i--) days.push(shiftDateString(today, -i))
  return days
}

/** Backfill always covers at least this window, entries or not. */
export const BACKFILL_FLOOR_DAYS = 365
/**
 * Hard ceiling on a backfill span. The diary can't predate the app, so any
 * "earliest entry" older than this is a corrupt timestamp (an epoch-zero
 * parse, a typo'd year) — without the cap it would queue decades of
 * per-day HealthKit reconciles.
 */
export const BACKFILL_MAX_DAYS = 1095

/**
 * The days a full-history rebuild should reconcile: every day from the
 * earliest diary entry through today, but never less than the floor window
 * (so days whose entries were all deleted still get their HealthKit samples
 * cleaned up) and never more than the cap.
 */
export function backfillDays(earliestDay: string | null, today: string = localDate()): string[] {
  const floorStart = shiftDateString(today, -(BACKFILL_FLOOR_DAYS - 1))
  const capStart = shiftDateString(today, -(BACKFILL_MAX_DAYS - 1))
  let start = earliestDay && earliestDay < floorStart ? earliestDay : floorStart
  if (start < capStart) start = capStart
  const days: string[] = []
  for (let d = start; d <= today; d = shiftDateString(d, 1)) days.push(d)
  return days
}

/** The UTC instants bounding a local day — the range handed to HealthKit. */
export function dayBounds(day: string, offsetMinutes: number): { start: Date; end: Date } {
  const { gte, lte } = localDayToUtcRange(day, day, offsetMinutes)
  return { start: new Date(gte), end: new Date(lte) }
}

// ── Persisted sync state ────────────────────────────────────────────────────

export const DIRTY_DAYS_KEY = 'health.nutrition.dirtyDays.v1'
export const DAY_LEDGER_KEY = 'health.nutrition.dayLedger.v1'
export const LAST_SWEEP_KEY = 'health.nutrition.lastSweepAt.v1'
export const AUTO_SYNC_KEY = 'health.nutrition.autoSync.v1'

/**
 * Cap on remembered day hashes. One entry per synced day at ~20 bytes; a year
 * of history is trivial, but the cap stops unbounded growth in a store that
 * also holds the diary cache.
 */
const LEDGER_MAX_DAYS = 400

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // best-effort — quota / private mode
  }
}

/** Days known to need a reconcile, oldest first. */
export function getDirtyDays(): string[] {
  const raw = readJson<unknown>(DIRTY_DAYS_KEY, [])
  if (!Array.isArray(raw)) return []
  return Array.from(new Set(raw.filter((d): d is string => typeof d === 'string' && !!d))).sort()
}

export function markDaysDirty(days: string[]): void {
  if (days.length === 0) return
  const next = new Set(getDirtyDays())
  for (const d of days) if (d) next.add(d)
  writeJson(DIRTY_DAYS_KEY, Array.from(next).sort())
}

export function clearDirtyDays(days: string[]): void {
  if (days.length === 0) return
  const drop = new Set(days)
  writeJson(
    DIRTY_DAYS_KEY,
    getDirtyDays().filter((d) => !drop.has(d)),
  )
}

/** day → daySetHash of the last state we successfully pushed. */
export function getDayLedger(): Record<string, string> {
  const raw = readJson<unknown>(DAY_LEDGER_KEY, {})
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as Record<string, string>
}

export function recordDaySynced(day: string, hash: string): void {
  const ledger = getDayLedger()
  ledger[day] = hash
  const days = Object.keys(ledger).sort()
  if (days.length > LEDGER_MAX_DAYS) {
    for (const stale of days.slice(0, days.length - LEDGER_MAX_DAYS)) delete ledger[stale]
  }
  writeJson(DAY_LEDGER_KEY, ledger)
}

/**
 * Forget what we believe HealthKit contains, so the next sync re-checks every
 * day from scratch. Used when the user disconnects and reconnects, or asks for
 * a forced resync — the ledger is only a cache of native state, never the
 * source of truth, so dropping it is always safe.
 */
export function resetDayLedger(): void {
  writeJson(DAY_LEDGER_KEY, {})
}

export function getLastSweepAt(): number | null {
  const raw = readJson<unknown>(LAST_SWEEP_KEY, null)
  return typeof raw === 'number' ? raw : null
}

export function setLastSweepAt(ms: number): void {
  writeJson(LAST_SWEEP_KEY, ms)
}

/** Auto-sync defaults to on: a connected user expects their meals to appear. */
export function isAutoSyncEnabled(): boolean {
  const raw = readJson<unknown>(AUTO_SYNC_KEY, true)
  return raw !== false
}

export function setAutoSyncEnabled(enabled: boolean): void {
  writeJson(AUTO_SYNC_KEY, enabled)
}
