import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Image as ImageIcon } from 'lucide-react'
import type { FoodEntry, MealType, NocoAttachmentMeta } from '../lib/types'
import { deriveEntryTitle } from '../lib/types'
import { deleteEntry, listChatMessages, listEntries, recordManualDeletionEvent } from '../lib/api'
import { readEntryCache, writeEntryCache } from '../lib/diary-cache'
import { reconstructDiaryFromChatHistory } from '../lib/diary-reconstruct'
import { reportError } from '../lib/errorReporter'
import { loadSettings } from '../lib/settings'
import { queueDeletion } from '../lib/deletion-queue'
import { PageHeader } from '../components/PageHeader'
import { EntryDetailModal } from '../components/EntryDetailModal'
import { SwipeableRow } from '../components/SwipeableRow'
import { SkeletonList } from '../components/Skeleton'
import { ErrorBanner } from '../components/ErrorBanner'
import {
  entryLocalDate,
  entryLocalHour,
  localDate,
  localOffsetMinutes,
  parseEntryDateTime,
  shiftDateString,
} from '../lib/time'

type Range = 'day' | 'week' | 'month'

/** Order in which meal sections render in the day view (MFP-style). */
const MEAL_ORDER: readonly MealType[] = [
  'Breakfast',
  'Lunch',
  'Dinner',
  'Snack',
  'Drink',
]

/**
 * The user's intended local-date window for the active range. Day mode is
 * a single date; week and month cover a backward window ending at the
 * anchor.
 */
function localBounds(range: Range, anchor: Date): { from: string; to: string } {
  if (range === 'day') {
    const d = localDate(anchor)
    return { from: d, to: d }
  }
  const start = new Date(anchor)
  if (range === 'week') start.setDate(anchor.getDate() - 6)
  else start.setDate(anchor.getDate() - 29)
  return { from: localDate(start), to: localDate(anchor) }
}

/**
 * The UTC-date window we ASK NocoDB for. Always one day wider on each side
 * than the local window — that buffer captures entries whose UTC date sits
 * on the previous or next calendar day relative to the user's local date.
 * Devnote #41 explains why: NocoDB's `exactDate` filter compares the row's
 * UTC date, not the user's local date, so a strict-equal local-day filter
 * would miss entries whose local-evening-time crosses UTC midnight.
 */
function fetchBounds(localFrom: string, localTo: string): { from: string; to: string } {
  return { from: shiftDateString(localFrom, -1), to: shiftDateString(localTo, 1) }
}

function formatTime(iso: string): string {
  if (!iso) return ''
  const d = parseEntryDateTime(iso)
  if (isNaN(d.getTime())) return iso
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function formatDateTime(iso: string): string {
  if (!iso) return ''
  const d = parseEntryDateTime(iso)
  if (isNaN(d.getTime())) return iso
  const date = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return `${date} · ${time}`
}

/**
 * Fallback Meal classification using the LOCAL hour of the entry. The
 * schema makes Meal non-null and the AI almost always sets it, but legacy
 * rows + the time-of-day inference need to agree with the rest of the
 * diary on what "local hour" means — passing the offsetMinutes from the
 * caller keeps that consistent (devnote #41). Matches api/chat.ts's
 * heuristic so the AI and UI agree.
 */
function inferMealFromTime(iso: string, offsetMinutes: number): MealType {
  const h = entryLocalHour(iso, offsetMinutes)
  if (h >= 4 && h < 10.5) return 'Breakfast'
  if (h >= 10.5 && h < 14) return 'Lunch'
  if (h >= 17 && h < 21) return 'Dinner'
  return 'Snack'
}

function entryMeal(e: FoodEntry, offsetMinutes: number): MealType {
  if (e.Meal && MEAL_ORDER.includes(e.Meal)) return e.Meal
  return inferMealFromTime(e.DateTime, offsetMinutes)
}

interface Totals {
  calories: number
  protein: number
  carbs: number
  fat: number
}

const ZERO_TOTALS: Totals = { calories: 0, protein: 0, carbs: 0, fat: 0 }

function sumEntries(entries: FoodEntry[]): Totals {
  return entries.reduce(
    (acc, e) => ({
      calories: acc.calories + (e.Calories ?? 0),
      protein: acc.protein + (e.Protein_g ?? 0),
      carbs: acc.carbs + (e.Carbs_g ?? 0),
      fat: acc.fat + (e.Fat_g ?? 0),
    }),
    ZERO_TOTALS,
  )
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function formatNavLabel(d: Date): string {
  const today = new Date()
  if (isSameLocalDay(d, today)) return 'Today'
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (isSameLocalDay(d, yesterday)) return 'Yesterday'
  const tomorrow = new Date(today)
  tomorrow.setDate(today.getDate() + 1)
  if (isSameLocalDay(d, tomorrow)) return 'Tomorrow'
  const now = today.getFullYear() === d.getFullYear()
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: now ? undefined : 'numeric',
  })
}

/**
 * Cache helpers moved to src/lib/diary-cache.ts (#106) so the
 * chat side can SEED it from successful tool results. See that
 * module for the full rationale.
 */

export function DiaryPage() {
  const [range, setRange] = useState<Range>('day')
  /** Anchor day for the day view AND end-of-window for week/month. */
  const [anchor, setAnchor] = useState<Date>(() => new Date())
  const [entries, setEntries] = useState<FoodEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /**
   * When the active `entries` came from the localStorage cache
   * (fetch failed, fallback). Drives the "showing cached data"
   * banner. Null when entries came from a fresh fetch.
   */
  const [cachedFrom, setCachedFrom] = useState<number | null>(null)
  /**
   * True when the active `entries` were reconstructed from
   * ChatHistory tool_results because both the live fetch and the
   * localStorage cache failed (#106). The cached-data banner shifts
   * its wording to "partial — built from your chat log" so users
   * understand it may be incomplete.
   */
  const [reconstructed, setReconstructed] = useState(false)
  const [settings] = useState(() => loadSettings())
  /** Currently-open detail modal entry, or null when closed. Lifted to the
   *  page level so the modal renders above the page chrome regardless of
   *  which view (day/week/month) launched it. */
  const [detailEntry, setDetailEntry] = useState<FoodEntry | null>(null)
  /**
   * Single-row-open-at-a-time state for the day-view swipe gestures
   * (devnote #62). Tracks which entry id is currently revealed and on
   * which side; opening any other row collapses this one. Lifted up to
   * the page level (not the MealSection) so the constraint applies
   * across meal sections — opening Lunch's row closes Breakfast's, etc.
   */
  const [swipeOpen, setSwipeOpen] = useState<{ id: number; side: 'left' | 'right' } | null>(null)

  /**
   * Local-date bounds the user is asking about. Drives both the fetch
   * window (widened by 1 day on each side) and the post-filter that
   * decides which entries to actually display.
   */
  const local = useMemo(() => localBounds(range, anchor), [range, anchor])
  const offsetMinutes = useMemo(() => localOffsetMinutes(), [])
  /** Bump to force a manual refetch — used by the Retry button on the
   *  error banner (devnote #83 batch 2). */
  const [refetchTick, setRefetchTick] = useState(0)

  // Stale-loading detection (devnote #100). If the listEntries fetch
  // is still in flight after 10s, show a "Still loading — tap to
  // retry" hint so the user can manually re-trigger instead of
  // staring at skeletons. Resets whenever a new fetch starts.
  const [stale, setStale] = useState(false)

  useEffect(() => {
    let cancelled = false
    const ctrl = new AbortController()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    setStale(false)
    setError(null)
    const bounds = fetchBounds(local.from, local.to)
    // Diagnostic logs (#103 follow-up). Joe was seeing skeletons
    // with no banner and no error — log entry-to-fetch and
    // fetch-result so the next bad report has trace evidence.
    console.log(`[diary] fetching from=${bounds.from} to=${bounds.to}`)
    // 5s stale hint (was 10s, #103 follow-up). The auto-refresh
    // banner shows sooner so Joe knows something is wrong and
    // has a Retry within 5s instead of staring at skeletons for
    // 10. The hard 15s timeout below is the final safety net.
    const staleTimer = setTimeout(() => {
      if (!cancelled) setStale(true)
    }, 5_000)
    // Hard local timeout (#103 follow-up). Even if request()'s
    // 20s timeout + the 4-attempt retry layer somehow doesn't
    // settle (Vercel function killed mid-stream, fetch hung),
    // this controller-abort guarantees the catch handler runs
    // within 15s and the UI exits the skeleton state.
    const hardTimer = setTimeout(() => {
      if (cancelled) return
      console.warn('[diary] hard 15s timeout — aborting fetch')
      ctrl.abort(new DOMException('diary hard timeout', 'TimeoutError'))
    }, 15_000)
    listEntries(bounds, { signal: ctrl.signal })
      .then((rows) => {
        if (!cancelled) {
          console.log(`[diary] fetched ${rows.length} rows`)
          setEntries(rows)
          setCachedFrom(null)
          setReconstructed(false)
          writeEntryCache(rows, bounds.from, bounds.to)
        }
      })
      .catch(async (e) => {
        if (cancelled) return
        const aborted = e instanceof DOMException && e.name === 'AbortError'
        // Our hard-timeout abort still needs to surface to the user
        // (vs. an effect-cleanup abort, which is silent). Detect by
        // looking at the reason we attached.
        const isHardTimeout =
          aborted && ctrl.signal.reason instanceof DOMException && ctrl.signal.reason.name === 'TimeoutError'
        if (aborted && !isHardTimeout) return
        const isCircuitOpen = e instanceof Error && e.name === 'CircuitOpenError'
        const looksLikeThrottle =
          isHardTimeout ||
          isCircuitOpen ||
          (e instanceof Error && /\b429\b|throttler|too many requests|timed out/i.test(e.message))
        console.warn(
          `[diary] error path: circuit=${isCircuitOpen} throttle=${looksLikeThrottle} hardTimeout=${isHardTimeout} msg=${e instanceof Error ? e.message : String(e)}`,
        )
        // Three-tier fallback for throttle-shape failures (#101 →
        // #103 → #106). In order:
        //   1) localStorage cache from a prior successful fetch OR
        //      seeded by chat-side tool results (#106).
        //   2) Reconstruction from ChatHistory tool_result rows
        //      (#106 last-resort) — for users who've never had a
        //      successful Diary fetch but DO have chat-side logs.
        //   3) Friendly "throttled, try Retry" banner.
        if (looksLikeThrottle) {
          const cache = readEntryCache()
          if (cache && cache.rows.length > 0) {
            setEntries(cache.rows)
            setCachedFrom(cache.cachedAt)
            setReconstructed(false)
            return
          }
          // Cache empty — try reconstructing from chat history
          // (#106). We pull the cached chat history rows, then
          // walk tool_result payloads for FoodEntry data.
          try {
            const chatRows = await listChatMessages({ signal: ctrl.signal })
            if (cancelled) return
            const recon = reconstructDiaryFromChatHistory(chatRows, local.from, local.to)
            if (recon.entries.length > 0) {
              setEntries(recon.entries)
              setCachedFrom(recon.newestEventAt ?? Date.now())
              setReconstructed(true)
              return
            }
          } catch {
            // chat history also unreachable — fall through to
            // the friendly error banner.
          }
          setError(
            isHardTimeout
              ? 'Server is slow — request timed out. Tap Retry to try again.'
              : 'Database is currently unavailable. Your most recent logs may be missing. Please try again in a few minutes.',
          )
          return
        }
        const msg = e instanceof Error ? e.message : String(e)
        setError(msg)
        if (!isCircuitOpen) {
          void reportError(msg, {
            component: 'diary',
            detail: { flow: 'list-entries', from: local.from, to: local.to },
          })
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
          setStale(false)
        }
      })
    return () => {
      cancelled = true
      ctrl.abort()
      clearTimeout(staleTimer)
      clearTimeout(hardTimer)
    }
  }, [local, refetchTick])

  /**
   * Post-filter the fetched UTC window down to entries whose LOCAL date
   * falls inside the user's intended range. This is the actual fix for
   * devnote #41 — without it, entries that crossed UTC midnight (e.g. a
   * 9pm-EDT dinner whose UTC date reads as "tomorrow") landed under the
   * wrong day in the diary.
   */
  const visibleEntries = useMemo(() => {
    return entries.filter((e) => {
      const d = entryLocalDate(e.DateTime, offsetMinutes)
      return d >= local.from && d <= local.to
    })
  }, [entries, local, offsetMinutes])

  const totals = useMemo(() => sumEntries(visibleEntries), [visibleEntries])

  function shiftDay(delta: number) {
    setAnchor((d) => {
      const next = new Date(d)
      next.setDate(d.getDate() + delta)
      return next
    })
  }

  function pickDate(value: string) {
    if (!value) return
    // <input type="date"> emits YYYY-MM-DD in local convention; building from
    // parts (rather than `new Date(value)`) avoids the off-by-one UTC parse.
    const [y, m, day] = value.split('-').map(Number)
    if (!y || !m || !day) return
    setAnchor(new Date(y, m - 1, day))
  }

  /**
   * User-initiated deletion via swipe → tap Delete (devnote #62).
   *
   * Confirms, deletes from NocoDB, drops the row from local state, and
   * queues a snapshot of the deleted entry so the next chat send can
   * inform the AI. The swipe-open row is collapsed regardless of the
   * confirm outcome — the user shouldn't be left staring at a red
   * Delete button after cancelling.
   *
   * AI-driven deletions (delete_food_entry tool) DO NOT funnel through
   * here — the AI already knows what it deleted. Only manual, UI-driven
   * deletions queue.
   */
  const handleDelete = useCallback(async (entry: FoodEntry) => {
    if (entry.Id == null) return
    setSwipeOpen(null)
    const title = deriveEntryTitle(entry)
    if (!confirm(`Delete this entry? It will be removed from your diary.\n\n"${title}"`)) {
      return
    }
    try {
      await deleteEntry(entry.Id)
      queueDeletion(entry)
      setEntries((cur) => cur.filter((e) => e.Id !== entry.Id))
      // If the detail modal is open on this entry, close it.
      setDetailEntry((cur) => (cur && cur.Id === entry.Id ? null : cur))
      // Persist a synthetic chat event so the same EventCard the AI
      // produces renders for this manual delete next time the user
      // opens Chat (devnote #66). Best-effort: a failure here doesn't
      // roll the delete back. The deletion-queue [USER ACTION CONTEXT]
      // (#62) is still the channel that informs the AI about manual
      // deletes; this endpoint is purely a UI-mirror artifact.
      void recordManualDeletionEvent(entry).catch((err) => {
        console.warn('manual-delete chat event failed:', err)
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      void reportError(msg, {
        component: 'diary',
        detail: { flow: 'delete-entry', entryId: entry.Id },
      })
    }
  }, [])

  const handleSwipeChange = useCallback(
    (id: number, side: 'left' | 'right' | null) => {
      if (side) {
        setSwipeOpen({ id, side })
      } else {
        setSwipeOpen((cur) => (cur?.id === id ? null : cur))
      }
    },
    [],
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Diary">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1" role="tablist" aria-label="Range">
            {(['day', 'week', 'month'] as Range[]).map((r) => (
              <button
                key={r}
                role="tab"
                aria-selected={range === r}
                onClick={() => setRange(r)}
                className={`rounded-md px-3 py-1.5 text-xs uppercase tracking-wide transition-colors ${
                  range === r
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          {range === 'day' && (
            <DayNavigator
              anchor={anchor}
              onPrev={() => shiftDay(-1)}
              onNext={() => shiftDay(1)}
              onToday={() => setAnchor(new Date())}
              onPick={pickDate}
            />
          )}
        </div>
      </PageHeader>

      {stale && loading && !error && cachedFrom == null && (
        // Stale-loading hint (#100). The fetch has been in flight for
        // 10+s — long enough that the user is probably wondering if
        // anything is happening. Offer a manual retry so they're
        // never trapped staring at skeletons indefinitely.
        <div className="mx-auto mt-3 flex max-w-3xl items-center justify-between gap-3 rounded-md border border-amber-700/40 bg-amber-900/20 px-3 py-2 text-xs text-amber-200">
          <span>Still loading — server might be throttled.</span>
          <button
            type="button"
            onClick={() => setRefetchTick((n) => n + 1)}
            className="rounded-md border border-amber-600/60 px-2 py-1 text-amber-100 hover:bg-amber-900/40"
          >
            Retry
          </button>
        </div>
      )}

      {cachedFrom != null && (
        // Cached-data banner (#101 → #106). Three modes:
        //   - cachedFrom + !reconstructed: localStorage cache from
        //     a prior successful Diary fetch or chat-seeded entry.
        //   - cachedFrom + reconstructed: built from ChatHistory
        //     tool_results because both fetch AND cache failed.
        //     This is partial by definition — explicit warning.
        // Both modes offer a Retry button.
        <div className="mx-auto mt-3 flex max-w-3xl items-center justify-between gap-3 rounded-md border border-slate-700/60 bg-slate-800/40 px-3 py-2 text-xs text-slate-300">
          <span>
            {reconstructed ? (
              <>
                Showing entries rebuilt from your chat log (server unavailable, may be partial).
              </>
            ) : (
              <>
                Showing cached entries (server unavailable). Saved{' '}
                {new Date(cachedFrom).toLocaleTimeString(undefined, {
                  hour: 'numeric',
                  minute: '2-digit',
                })}
                .
              </>
            )}
          </span>
          <button
            type="button"
            onClick={() => setRefetchTick((n) => n + 1)}
            className="rounded-md border border-slate-600/60 px-2 py-1 text-slate-200 hover:bg-slate-800/80"
          >
            Retry
          </button>
        </div>
      )}

      {range === 'day' ? (
        <DayView
          entries={visibleEntries}
          totals={totals}
          loading={loading}
          error={error}
          onRetry={() => setRefetchTick((n) => n + 1)}
          dailyKcalTarget={settings.dailyKcal}
          dailyProteinTarget={settings.dailyProteinG}
          offsetMinutes={offsetMinutes}
          onOpenEntry={setDetailEntry}
          onDeleteEntry={handleDelete}
          swipeOpen={swipeOpen}
          onSwipeChange={handleSwipeChange}
        />
      ) : (
        <RangeView
          entries={visibleEntries}
          totals={totals}
          loading={loading}
          error={error}
          onRetry={() => setRefetchTick((n) => n + 1)}
          offsetMinutes={offsetMinutes}
          onOpenEntry={setDetailEntry}
        />
      )}

      {detailEntry && (
        <EntryDetailModal entry={detailEntry} onClose={() => setDetailEntry(null)} />
      )}
    </div>
  )
}

function DayNavigator({
  anchor,
  onPrev,
  onNext,
  onToday,
  onPick,
}: {
  anchor: Date
  onPrev: () => void
  onNext: () => void
  onToday: () => void
  onPick: (value: string) => void
}) {
  const isToday = isSameLocalDay(anchor, new Date())
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={onPrev}
        aria-label="Previous day"
        className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-200"
      >
        <ChevronLeft size={16} strokeWidth={1.75} />
      </button>
      <label className="relative">
        <span className="sr-only">Pick date</span>
        <span
          className="block min-w-[7rem] rounded-md bg-slate-800/40 px-2.5 py-1 text-center text-xs font-medium text-slate-200"
          aria-hidden="true"
        >
          {formatNavLabel(anchor)}
        </span>
        <input
          type="date"
          value={localDate(anchor)}
          onChange={(e) => onPick(e.target.value)}
          // The native input is overlaid invisibly so the styled label stays
          // visible while still being keyboard- and screen-reader-accessible.
          className="absolute inset-0 cursor-pointer opacity-0"
        />
      </label>
      <button
        type="button"
        onClick={onNext}
        aria-label="Next day"
        className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-200"
      >
        <ChevronRight size={16} strokeWidth={1.75} />
      </button>
      {!isToday && (
        <button
          type="button"
          onClick={onToday}
          className="ml-1 rounded-md px-2 py-1 text-[11px] uppercase tracking-wide text-slate-500 hover:text-slate-200"
        >
          Today
        </button>
      )}
    </div>
  )
}

function DayView({
  entries,
  totals,
  loading,
  error,
  onRetry,
  dailyKcalTarget,
  dailyProteinTarget,
  offsetMinutes,
  onOpenEntry,
  onDeleteEntry,
  swipeOpen,
  onSwipeChange,
}: {
  entries: FoodEntry[]
  totals: Totals
  loading: boolean
  error: string | null
  onRetry: () => void
  dailyKcalTarget: number
  dailyProteinTarget: number
  offsetMinutes: number
  onOpenEntry: (e: FoodEntry) => void
  onDeleteEntry: (e: FoodEntry) => void
  swipeOpen: { id: number; side: 'left' | 'right' } | null
  onSwipeChange: (id: number, side: 'left' | 'right' | null) => void
}) {
  const remaining = Math.max(0, Math.round(dailyKcalTarget - totals.calories))
  const over = Math.max(0, Math.round(totals.calories - dailyKcalTarget))

  /** Group entries by Meal in canonical order. */
  const grouped = useMemo(() => {
    const buckets = new Map<MealType, FoodEntry[]>()
    for (const m of MEAL_ORDER) buckets.set(m, [])
    const sorted = [...entries].sort((a, b) =>
      (a.DateTime ?? '').localeCompare(b.DateTime ?? ''),
    )
    for (const e of sorted) buckets.get(entryMeal(e, offsetMinutes))!.push(e)
    return buckets
  }, [entries, offsetMinutes])

  return (
    <div className="flex min-h-0 flex-1 flex-col px-3 pt-3 md:px-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        {/* Compact summary strip */}
        <div className="flex items-center justify-between rounded-md border border-slate-800/60 bg-slate-900/40 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wide text-slate-500">Eaten</div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono text-2xl font-semibold tabular-nums text-slate-100">
                {Math.round(totals.calories)}
              </span>
              <span className="text-xs text-slate-500">/ {dailyKcalTarget} kcal</span>
            </div>
          </div>
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-wide text-slate-500">
              {over > 0 ? 'Over' : 'Left'}
            </div>
            <div
              className={`font-mono text-2xl font-semibold tabular-nums ${
                over > 0 ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {over > 0 ? `+${over}` : remaining}
            </div>
          </div>
        </div>

        {/* Macro micro-strip */}
        <div className="grid grid-cols-3 gap-2 rounded-md border border-slate-800/60 bg-slate-900/40 px-3 py-2 text-center text-[11px]">
          <MacroChip label="P" value={totals.protein} target={dailyProteinTarget} />
          <MacroChip label="C" value={totals.carbs} />
          <MacroChip label="F" value={totals.fat} />
        </div>
      </div>

      <div className="mx-auto mt-2 flex min-h-0 w-full max-w-3xl flex-1 flex-col">
        {loading && entries.length === 0 && !error && <SkeletonList count={4} />}
        {error && <ErrorBanner message={error} onRetry={onRetry} />}
        {!loading && entries.length === 0 && !error && (
          <div className="rounded-md border border-dashed border-slate-800 px-4 py-8 text-center text-xs text-slate-500">
            No entries logged. Open Chat to log something.
          </div>
        )}

        {/*
          Scroll the meal sections, not the page. Every meal in
          MEAL_ORDER renders unconditionally (devnote #43) so the
          structure of the day is visible even before any entries are
          logged. Empty sections render a muted "No entries" line; non-
          empty ones render the entry list and a real subtotal.
        */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {MEAL_ORDER.map((meal) => {
            const items = grouped.get(meal) ?? []
            const sub = items.length === 0 ? ZERO_TOTALS : sumEntries(items)
            return (
              <MealSection
                key={meal}
                meal={meal}
                entries={items}
                subtotal={sub}
                onOpenEntry={onOpenEntry}
                onDeleteEntry={onDeleteEntry}
                swipeOpen={swipeOpen}
                onSwipeChange={onSwipeChange}
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}

function MealSection({
  meal,
  entries,
  subtotal,
  onOpenEntry,
  onDeleteEntry,
  swipeOpen,
  onSwipeChange,
}: {
  meal: MealType
  entries: FoodEntry[]
  subtotal: Totals
  onOpenEntry: (e: FoodEntry) => void
  onDeleteEntry: (e: FoodEntry) => void
  swipeOpen: { id: number; side: 'left' | 'right' } | null
  onSwipeChange: (id: number, side: 'left' | 'right' | null) => void
}) {
  const empty = entries.length === 0
  return (
    <section className="border-t border-slate-800/40 first:border-t-0 py-2">
      <header className="flex items-baseline justify-between">
        <h3 className={`text-[11px] font-semibold uppercase tracking-wide ${empty ? 'text-slate-600' : 'text-slate-400'}`}>
          {meal}
        </h3>
        <span className="font-mono text-[11px] tabular-nums text-slate-500">
          {Math.round(subtotal.calories)} kcal · P{Math.round(subtotal.protein)} · C{Math.round(subtotal.carbs)} · F{Math.round(subtotal.fat)}
        </span>
      </header>
      {empty ? (
        // Quiet empty-state line so the section still has a visible body
        // (devnote #43). Same horizontal rhythm as a real DayEntryRow so
        // it doesn't feel collapsed.
        <div className="mt-1 py-2 text-[12px] italic text-slate-600">No entries</div>
      ) : (
        <ul className="mt-1 divide-y divide-slate-800/40">
          {entries.map((e) => (
            <SwipeableRow
              key={e.Id}
              // Single-row-open across the whole DayView. e.Id is the row
              // anchor; null when this row isn't the open one.
              isOpen={swipeOpen != null && e.Id != null && swipeOpen.id === e.Id ? swipeOpen.side : null}
              onOpenChange={(side) => {
                if (e.Id != null) onSwipeChange(e.Id, side)
              }}
              // Right-side action (revealed by swipe-LEFT) = Delete. We
              // do NOT wire a left-side action — there is no inline edit
              // affordance in the diary today, and a stub Edit button
              // would just be misleading (devnote #62).
              rightAction={{ onTap: () => onDeleteEntry(e) }}
            >
              <DayEntryRow entry={e} onOpen={() => onOpenEntry(e)} />
            </SwipeableRow>
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * Compact day-list row. Title + minimal metadata; tap opens the detail
 * modal (devnote feature #35) where Description renders as markdown and
 * Photos surface as thumbnails. The whole row is the click target so the
 * tap target is generous on mobile.
 */
function DayEntryRow({ entry, onOpen }: { entry: FoodEntry; onOpen: () => void }) {
  const title = deriveEntryTitle(entry)
  const photoCount = countPhotos(entry.Photos)
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-3 py-2 text-left transition-colors hover:bg-slate-900/40"
      >
        <span className="w-12 shrink-0 text-[11px] tabular-nums text-slate-500">
          {formatTime(entry.DateTime)}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-slate-100">{title}</span>
        {photoCount > 0 && (
          <span
            aria-label={`${photoCount} photo${photoCount === 1 ? '' : 's'}`}
            className="flex shrink-0 items-center gap-0.5 text-[10px] text-slate-500"
          >
            <ImageIcon size={11} strokeWidth={1.75} />
            {photoCount > 1 && <span className="tabular-nums">{photoCount}</span>}
          </span>
        )}
        <span className="shrink-0 font-mono text-xs tabular-nums text-slate-300">
          {Math.round(entry.Calories ?? 0)}
        </span>
      </button>
    </li>
  )
}

function countPhotos(raw: FoodEntry['Photos']): number {
  if (!raw) return 0
  if (Array.isArray(raw)) return (raw as NocoAttachmentMeta[]).length
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.length : 0
    } catch {
      return 0
    }
  }
  return 0
}

function MacroChip({
  label,
  value,
  target,
}: {
  label: string
  value: number
  target?: number
}) {
  // The unit `g` lives INSIDE each numeric span so it inherits that
  // span's colour — devnote #45: previously the trailing g rendered
  // in the consumed-value colour even when paired with the target
  // (slate-600), which read as inconsistent.
  // The "n left" remaining indicator is intentionally gone — devnote
  // #44, Joe didn't want it on the protein chip and the carb/fat
  // chips never carried it anyway.
  return (
    <div>
      <span className="font-mono tabular-nums">
        <span className="text-slate-200">{Math.round(value)}g</span>
        {target ? <span className="text-slate-600">{` / ${target}g`}</span> : null}
      </span>
      <span className="ml-1 text-slate-600">{label}</span>
    </div>
  )
}

function RangeView({
  entries,
  totals,
  loading,
  error,
  onRetry,
  offsetMinutes,
  onOpenEntry,
}: {
  entries: FoodEntry[]
  totals: Totals
  loading: boolean
  error: string | null
  onRetry: () => void
  offsetMinutes: number
  onOpenEntry: (e: FoodEntry) => void
}) {
  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 md:px-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-5">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Total</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-4xl font-semibold tracking-tight tabular-nums text-slate-100">
              {Math.round(totals.calories)}
            </span>
            <span className="text-sm text-slate-500">kcal</span>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-4 text-xs text-slate-400">
            <RangeMacro label="Protein" value={totals.protein} />
            <RangeMacro label="Carbs" value={totals.carbs} />
            <RangeMacro label="Fat" value={totals.fat} />
          </div>
        </div>

        {loading && entries.length === 0 && !error && <SkeletonList count={4} />}
        {error && <ErrorBanner message={error} onRetry={onRetry} />}

        {!loading && entries.length === 0 && !error && (
          <div className="rounded-md border border-dashed border-slate-800 px-4 py-10 text-center text-xs text-slate-500">
            No entries.
          </div>
        )}

        <ul className="space-y-2">
          {entries.map((e) => (
            <li key={e.Id}>
              <button
                type="button"
                onClick={() => onOpenEntry(e)}
                className="block w-full rounded-md border border-slate-800/60 bg-slate-900/40 p-3 text-left transition-colors hover:border-slate-700 hover:bg-slate-900/70"
              >
                <div className="flex items-center justify-between gap-3 text-[11px] uppercase tracking-wide text-slate-500">
                  <span>
                    {formatDateTime(e.DateTime)} · {entryMeal(e, offsetMinutes)}
                  </span>
                  <span className="font-mono tabular-nums text-slate-300">
                    {Math.round(e.Calories ?? 0)} kcal
                  </span>
                </div>
                <div className="mt-1 text-sm font-medium text-slate-100">{deriveEntryTitle(e)}</div>
                <div className="mt-1 text-[11px] text-slate-500">
                  P {Math.round(e.Protein_g ?? 0)}g · C {Math.round(e.Carbs_g ?? 0)}g · F{' '}
                  {Math.round(e.Fat_g ?? 0)}g
                </div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function RangeMacro({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-slate-600">{label}</div>
      <div className="font-mono text-sm tabular-nums text-slate-200">{Math.round(value)}g</div>
    </div>
  )
}
