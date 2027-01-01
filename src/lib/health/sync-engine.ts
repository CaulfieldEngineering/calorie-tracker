import { App as CapApp } from '@capacitor/app'
import { confirmedEntries } from '../api'
import { dayOf, ENTRIES_CHANGED_EVENT } from '../diary'
import { localDate, localOffsetMinutes, shiftDateString } from '../time'
import type { FoodEntry } from '../types'
import { health, isUnimplementedError } from './index'
import { isHealthConnected, isHealthNativePlatform } from './connection'
import {
  backfillDays,
  clearDirtyDays,
  dayBounds,
  daySetHash,
  entriesToSamples,
  getDayLedger,
  getDirtyDays,
  getLastSweepAt,
  isAutoSyncEnabled,
  markDaysDirty,
  recentDays,
  recordDaySynced,
  setLastSweepAt,
} from './nutrition-sync'

/**
 * The nutrition sync engine — keeps Apple Health matching the app's diary.
 *
 * Design in one line: **entries change → the affected days go on a queue → the
 * queue is drained by reconciling each day against HealthKit.**
 *
 * Three things put days on the queue, which together cover every way an entry
 * can come or go:
 *
 *  1. `ct:entries-changed` — the app's existing one-and-only entry-change
 *     signal (`diary-cache`), now carrying the affected days. This catches
 *     AI chat logging, edits and deletes in the Diary, and saved-meal logging,
 *     because every one of them funnels through the diary cache.
 *  2. **App resume + launch** — a rolling sweep of the last week. Entries
 *     logged on the web (or by any path that never touched this device's
 *     cache) can only be discovered by looking, and the phone is often not
 *     even open when they're created.
 *  3. **Manual sync / backfill** in Settings — a wider window on demand.
 *
 * Draining is deliberately cheap for the common case: each day carries a
 * fingerprint of the entry set last pushed, so an unchanged day costs one
 * comparison and no HealthKit traffic at all.
 *
 * Everything here is native-only. On web every entry point returns a skipped
 * result, so importing this module in the browser bundle is inert.
 */

/** Rolling window swept on launch/resume — covers late edits to recent days. */
const AUTO_WINDOW_DAYS = 7
/** Window for the Settings "Sync now" button. */
export const MANUAL_WINDOW_DAYS = 30
/**
 * Emit per-day progress events only for runs at least this long — a 1-day
 * change sync finishing in one hop has nothing worth animating.
 */
const PROGRESS_MIN_DAYS = 15
/** Don't re-sweep more often than this on resume; explicit syncs bypass it. */
const SWEEP_DEBOUNCE_MS = 5 * 60_000
/** Coalesce bursts of entry changes (the AI often writes several at once). */
const CHANGE_DEBOUNCE_MS = 1_500

export type SyncSkipReason =
  | 'web'
  | 'disconnected'
  | 'auto-sync-off'
  | 'write-denied'
  | 'nothing-to-do'
  | 'shell-too-old'

export interface SyncSummary {
  ok: boolean
  /** True on intermediate progress events; the final summary omits it. */
  running?: boolean
  /** Set when nothing ran; `ok` is still true — skipping isn't failing. */
  skipped?: SyncSkipReason
  daysConsidered: number
  daysReconciled: number
  written: number
  deleted: number
  unchanged: number
  /** Days that failed and stay queued for the next attempt. */
  failedDays: string[]
  error?: string
  at: number
}

/** Fired after every run so Settings can render live status. */
export const HEALTH_SYNC_EVENT = 'ct:health-sync'

let lastSummary: SyncSummary | null = null
/**
 * True once a native shell has told us `reconcileNutrition` doesn't exist.
 * We then stop trying and surface "update the app" instead of falling back to
 * the old append-only write — silently re-adding duplicate meals to someone's
 * health record is worse than not syncing until they update.
 */
let shellTooOld = false

export function getLastSyncSummary(): SyncSummary | null {
  return lastSummary
}

export function isShellTooOld(): boolean {
  return shellTooOld
}

function publish(summary: SyncSummary): SyncSummary {
  lastSummary = summary
  try {
    window.dispatchEvent(new CustomEvent(HEALTH_SYNC_EVENT, { detail: summary }))
  } catch {
    // SSR / test environments without window.
  }
  return summary
}

/**
 * Intermediate progress — event only, never stored as the last summary, so a
 * half-done run is never mistaken for a result.
 */
function emitProgress(summary: SyncSummary): void {
  try {
    window.dispatchEvent(new CustomEvent(HEALTH_SYNC_EVENT, { detail: summary }))
  } catch {
    // SSR / test environments without window.
  }
}

function skip(reason: SyncSkipReason): SyncSummary {
  // A skip is a non-event: don't clobber the last real result the UI is
  // showing, just report it to the caller.
  return {
    ok: true,
    skipped: reason,
    daysConsidered: 0,
    daysReconciled: 0,
    written: 0,
    deleted: 0,
    unchanged: 0,
    failedDays: [],
    at: Date.now(),
  }
}

/**
 * Fetch the entries for a set of days in one request and bucket them by local
 * day. One call for the whole span beats one per day, and the extra days a
 * contiguous fetch pulls in are simply ignored.
 *
 * Throws if the fetch fails — callers must not treat a failure as "no entries",
 * because reconciling a day with an empty set *deletes* that day's meals.
 */
async function fetchEntriesByDay(days: string[], offset: number): Promise<Map<string, FoodEntry[]>> {
  const sorted = [...days].sort()
  // A day wider on each side: the server cuts days by today's clock, the diary by each entry's own.
  const from = shiftDateString(sorted[0], -1)
  const to = shiftDateString(sorted[sorted.length - 1], 1)
  const rows = await confirmedEntries({ from, to, offsetMinutes: offset })

  const byDay = new Map<string, FoodEntry[]>()
  for (const day of sorted) byDay.set(day, [])
  for (const row of rows) {
    const day = dayOf(row)
    const bucket = byDay.get(day)
    if (bucket) bucket.push(row)
  }
  return byDay
}

/** Serializes runs — two reconciles of the same day at once would race. */
let inFlight: Promise<SyncSummary> = Promise.resolve(skip('nothing-to-do'))

async function runSync(days: string[], force: boolean): Promise<SyncSummary> {
  if (!isHealthNativePlatform()) return skip('web')
  if (!isHealthConnected()) return skip('disconnected')
  if (shellTooOld) return skip('shell-too-old')

  const targets = Array.from(new Set(days.filter(Boolean))).sort()
  if (targets.length === 0) return skip('nothing-to-do')

  // Writing is the whole point; if the user denied it in the Health app there
  // is nothing useful to do and retrying on every change just burns cycles.
  // Published (not just returned) so Settings can surface the reason even when
  // the run was triggered in the background rather than by a button.
  const writeStatus = await health.getWriteStatus()
  if (writeStatus.dietaryEnergy === 'denied') return publish(skip('write-denied'))

  const offset = localOffsetMinutes()
  const ledger = getDayLedger()

  let byDay: Map<string, FoodEntry[]>
  try {
    byDay = await fetchEntriesByDay(targets, offset)
  } catch (e) {
    // Couldn't read the diary — leave every day queued and change nothing.
    markDaysDirty(targets)
    return publish({
      ok: false,
      daysConsidered: targets.length,
      daysReconciled: 0,
      written: 0,
      deleted: 0,
      unchanged: 0,
      failedDays: targets,
      error: e instanceof Error ? e.message : String(e),
      at: Date.now(),
    })
  }

  let written = 0
  let deleted = 0
  let unchanged = 0
  let reconciled = 0
  let processed = 0
  const failedDays: string[] = []
  const syncedDays: string[] = []
  let error: string | undefined
  const showProgress = targets.length >= PROGRESS_MIN_DAYS

  for (const day of targets) {
    const entries = byDay.get(day) ?? []
    const samples = entriesToSamples(entries)
    const hash = daySetHash(samples)

    processed++
    if (showProgress) {
      emitProgress({
        ok: true,
        running: true,
        daysConsidered: targets.length,
        daysReconciled: processed,
        written,
        deleted,
        unchanged,
        failedDays,
        at: Date.now(),
      })
    }

    // Unchanged since the last successful push — skip the native round trip.
    if (!force && ledger[day] === hash) {
      syncedDays.push(day)
      continue
    }

    try {
      const { start, end } = dayBounds(day, offset)
      const res = await health.reconcileNutrition(start, end, samples)
      written += res.written
      deleted += res.deleted
      unchanged += res.unchanged
      reconciled++
      recordDaySynced(day, hash)
      syncedDays.push(day)
    } catch (e) {
      if (isUnimplementedError(e)) {
        // Old native shell. Stop here rather than half-syncing, and leave the
        // remaining days queued for after the user updates the app.
        shellTooOld = true
        markDaysDirty(targets.filter((d) => !syncedDays.includes(d)))
        return publish({
          ok: true,
          skipped: 'shell-too-old',
          daysConsidered: targets.length,
          daysReconciled: reconciled,
          written,
          deleted,
          unchanged,
          failedDays: [],
          at: Date.now(),
        })
      }
      failedDays.push(day)
      error = e instanceof Error ? e.message : String(e)
    }
  }

  // Days that succeeded leave the queue; failures stay on it and are retried
  // by the next change, resume, or manual sync.
  clearDirtyDays(syncedDays)
  if (failedDays.length > 0) markDaysDirty(failedDays)

  return publish({
    ok: failedDays.length === 0,
    daysConsidered: targets.length,
    daysReconciled: reconciled,
    written,
    deleted,
    unchanged,
    failedDays,
    error,
    at: Date.now(),
  })
}

/** Queue a sync behind any run already in progress. */
function enqueue(days: string[], force: boolean): Promise<SyncSummary> {
  inFlight = inFlight.catch(() => skip('nothing-to-do')).then(() => runSync(days, force))
  return inFlight
}

/**
 * Reconcile specific days (plus anything already queued). This is what the
 * change listener calls.
 */
export function syncDays(days: string[]): Promise<SyncSummary> {
  markDaysDirty(days)
  return enqueue([...getDirtyDays(), ...days], false)
}

/** Drain whatever is queued, without adding anything. */
export function syncPending(): Promise<SyncSummary> {
  const pending = getDirtyDays()
  if (pending.length === 0) return Promise.resolve(skip('nothing-to-do'))
  return enqueue(pending, false)
}

/**
 * Sweep a rolling window ending today, plus anything queued. `force` re-checks
 * every day against HealthKit even if our ledger says it is already in sync —
 * that is the escape hatch for "the data looks wrong, just fix it".
 */
export function syncWindow(windowDays: number, force = false): Promise<SyncSummary> {
  setLastSweepAt(Date.now())
  return enqueue([...recentDays(windowDays), ...getDirtyDays()], force)
}

/** Manual "Sync now" — always does real work, ignoring the sweep debounce. */
export function syncNow(): Promise<SyncSummary> {
  return syncWindow(MANUAL_WINDOW_DAYS, false)
}

/**
 * "Rebuild history" — reconcile every day from the earliest diary entry
 * through today (never less than a year, never more than the safety cap),
 * re-checking each against HealthKit even when the local ledger says it's in
 * sync. This is the backfill / repair action: it fixes days from before the
 * sync existed and clears duplicates the old append-only sync left behind.
 */
export async function backfillHistory(): Promise<SyncSummary> {
  let earliest: string | null = null
  try {
    const offset = localOffsetMinutes()
    const rows = await confirmedEntries({ from: '2000-01-01', to: localDate(), offsetMinutes: offset })
    for (const r of rows) {
      const day = dayOf(r)
      if (day && (earliest === null || day < earliest)) earliest = day
    }
  } catch {
    // Couldn't read the diary — fall back to the floor window. runSync does
    // its own fetch and will surface a real failure if the API stays down.
  }
  setLastSweepAt(Date.now())
  return enqueue([...backfillDays(earliest), ...getDirtyDays()], true)
}

function sweepIfStale(): void {
  if (!isAutoSyncEnabled()) return
  const last = getLastSweepAt()
  if (last != null && Date.now() - last < SWEEP_DEBOUNCE_MS) {
    // Too soon for a full sweep, but never sit on known-dirty days.
    void syncPending()
    return
  }
  void syncWindow(AUTO_WINDOW_DAYS)
}

let changeTimer: ReturnType<typeof setTimeout> | null = null
let pendingDays = new Set<string>()

function onEntriesChanged(event: Event): void {
  if (!isAutoSyncEnabled()) return
  const detail = (event as CustomEvent).detail as { days?: unknown } | undefined
  const days = Array.isArray(detail?.days)
    ? detail.days.filter((d): d is string => typeof d === 'string' && !!d)
    : []
  // A cache write with no day detail is a plain read (a Diary fetch refreshing
  // its rows) — nothing to push. Only the mutating paths tag their days.
  if (days.length === 0) return

  for (const d of days) pendingDays.add(d)
  // Persist immediately so a change survives the app being backgrounded
  // before the debounce fires.
  markDaysDirty(days)

  if (changeTimer) clearTimeout(changeTimer)
  changeTimer = setTimeout(() => {
    changeTimer = null
    const batch = Array.from(pendingDays)
    pendingDays = new Set()
    void syncDays(batch)
  }, CHANGE_DEBOUNCE_MS)
}

let initialized = false

/**
 * Idempotent. Called once from the native-bridge mount, alongside the widget
 * bridge — same lifecycle, same native-only guard.
 */
export function initNutritionSync(): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  if (!isHealthNativePlatform()) return

  window.addEventListener(ENTRIES_CHANGED_EVENT, onEntriesChanged)

  // Foreground sweep: catches anything logged while the app was closed —
  // notably entries logged on the web, which never touch this device's cache.
  void CapApp.addListener('appStateChange', ({ isActive }) => {
    if (isActive) sweepIfStale()
  })

  // And once at launch.
  sweepIfStale()
}

/**
 * Reset engine state. Called when the user disconnects Apple Health so a later
 * reconnect re-checks every day instead of trusting a ledger describing data
 * the user may have deleted in the Health app meanwhile.
 */
export function resetSyncEngineState(): void {
  shellTooOld = false
  lastSummary = null
  pendingDays = new Set()
  if (changeTimer) {
    clearTimeout(changeTimer)
    changeTimer = null
  }
}

/** Today's local date — small helper so the UI and engine agree on "today". */
export function today(): string {
  return localDate()
}
