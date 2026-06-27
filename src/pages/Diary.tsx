import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Image as ImageIcon } from 'lucide-react'
import type { FoodEntry, MealType, NocoAttachmentMeta } from '../lib/types'
import { deriveEntryTitle } from '../lib/types'
import { deleteEntry, listEntries, recordManualDeletionEvent } from '../lib/api'
import { readEntryCache, writeEntryCache } from '../lib/diary-cache'
import { aggregateByLocalDay, type DayRollup } from '../lib/diary-aggregate'
import { reportError } from '../lib/errorReporter'
import { loadSettings } from '../lib/settings'
import { queueDeletion } from '../lib/deletion-queue'
import { PageHeader } from '../components/PageHeader'
import { EntryDetailModal } from '../components/EntryDetailModal'
import { SwipeableRow } from '../components/SwipeableRow'
import { SkeletonList } from '../components/Skeleton'
import { ErrorBanner } from '../components/ErrorBanner'
import { DiaryExportButton } from '../components/DiaryExportButton'
import { EnergyBalanceCard } from '../components/EnergyBalanceCard'
import {
  entryLocalDate,
  entryLocalHour,
  localDate,
  localOffsetMinutes,
  parseEntryDateTime,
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
 * #131b — the old fetchBounds widened the local window by ±1 UTC day,
 * relying on the server's exactDate filter + the client's local-date
 * post-filter to land on the right entries. That worked when the
 * boundary code was correct but was fragile to upper-bound-midnight
 * cutoff bugs (Joe's pot roast at 2026-06-13T00:57Z, intended local
 * June 12 EDT, was filtered out by the server before the client could
 * post-filter it back in). The listEntries call now sends the LOCAL
 * date range + offsetMinutes; the server translates to an exact UTC
 * instant range. No widening dance needed.
 *
 * The client post-filter below stays as defense-in-depth — costs
 * nothing for typical day views and catches the (rare) case where
 * the client and server disagree on offsetMinutes (e.g. user crossed
 * a DST boundary mid-session).
 */

/**
 * Image-export label drawn above the captured content (#131). Day
 * gets a single date; week/month get a range. Locale is the user's
 * default — long-month format reads naturally everywhere.
 */
function buildExportRangeLabel(range: Range, from: string, to: string): string {
  if (range === 'day') return `Diary — ${formatYmdLong(from)}`
  if (from === to) return `Diary — ${formatYmdLong(from)}`
  return `Diary — ${formatYmdLong(from)} – ${formatYmdLong(to)}`
}

/**
 * Filename slug for download / share (#131). Plain ISO dates so the
 * file sorts naturally in any folder.
 */
function buildExportFilenameSlug(range: Range, from: string, to: string): string {
  if (range === 'day') return `diary-${from}`
  if (from === to) return `diary-${from}`
  return `diary-${from}-to-${to}`
}

function formatYmdLong(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  if (!y || !m || !d) return ymd
  // Construct at noon-local so DST edge dates don't slip a day under
  // toLocaleDateString.
  const dt = new Date(y, m - 1, d, 12)
  return dt.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function formatTime(iso: string): string {
  if (!iso) return ''
  const d = parseEntryDateTime(iso)
  if (isNaN(d.getTime())) return iso
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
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

  // Capture target for the image export (devnote #131). Wraps the
  // active DayView / RangeView; the export helper walks its descendants
  // looking for the inner overflow-y:auto scroll container so it can
  // temporarily un-clip the list and render its full height.
  const exportRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    const ctrl = new AbortController()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    setStale(false)
    setError(null)
    // #131b — send the LOCAL date range plus the user's offset, not a
    // ±1-day-widened UTC window. The server's new local-day path
    // computes the exact UTC instant range so the lookup is precise
    // and there's no upper-bound-midnight cliff to fall off.
    const bounds = { from: local.from, to: local.to, offsetMinutes }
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
        // Two-tier fallback for throttle-shape failures (#101 → #113
        // stability cleanup). The #106 chat-history reconstruction
        // layer was removed — Supabase doesn't have the multi-day
        // throttle storms that made it necessary, and walking chat
        // history on every Diary error added latency. Now:
        //   1) localStorage cache from a prior successful fetch OR
        //      seeded by chat-side tool results (#106 cache only).
        //   2) Friendly "server slow, tap Retry" banner.
        if (looksLikeThrottle) {
          const cache = readEntryCache()
          if (cache && cache.rows.length > 0) {
            setEntries(cache.rows)
            setCachedFrom(cache.cachedAt)
            return
          }
          setError(
            isHardTimeout
              ? 'Server is slow — request timed out. Tap Retry to try again.'
              : 'Database is currently unavailable. Tap Retry, or try again in a few minutes.',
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
    // offsetMinutes is captured from useMemo([]) so it's a stable
    // reference for the lifetime of the component; including it in the
    // deps array is satisfying the lint without changing behavior.
  }, [local, offsetMinutes, refetchTick])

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
        {/*
          Header chrome layout (#132). On mobile we stack into two
          rows: row 1 = range tabs (left) + Export menu (right),
          row 2 = the DayNavigator (full-width, day view only). On
          desktop everything collapses to a single justify-between
          row: tabs left, DayNavigator middle, Export right.

          The previous single-row mobile layout overflowed (~410–460px
          of content against ~358px iPhone usable width), clipping the
          right chevron + the Export button off the visible area. The
          flex-wrap + order trick keeps one DOM tree while letting CSS
          re-arrange across breakpoints — no duplicated components, no
          state to thread across two render sites.
        */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 md:flex-nowrap md:justify-between md:gap-x-3">
          <div
            className="order-1 flex items-center gap-1"
            role="tablist"
            aria-label="Range"
          >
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
            <div className="order-3 flex basis-full items-center md:order-2 md:basis-auto">
              <DayNavigator
                anchor={anchor}
                onPrev={() => shiftDay(-1)}
                onNext={() => shiftDay(1)}
                onToday={() => setAnchor(new Date())}
                onPick={pickDate}
              />
            </div>
          )}
          {/*
            Image export (devnote #131). order-2 on mobile keeps it
            on row 1 to the right of the tabs (ml-auto pushes it to
            the row's right edge); md:order-3 moves it after the
            DayNavigator on desktop. Disabled until entries load so
            we don't capture skeletons; empty periods still export
            (image shows the empty-state copy).
          */}
          <div className="order-2 ml-auto md:order-3 md:ml-0">
            <DiaryExportButton
              getCaptureNode={() => exportRef.current}
              rangeLabel={buildExportRangeLabel(range, local.from, local.to)}
              filenameSlug={buildExportFilenameSlug(range, local.from, local.to)}
              disabled={loading && entries.length === 0}
            />
          </div>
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
        // Cached-data banner. Shown when the live fetch failed and we
        // fell back to the localStorage cache from a prior successful
        // fetch or chat-side tool seeding (#106 cache only — the
        // chat-history reconstruction layer was removed in #113
        // stability cleanup).
        <div className="mx-auto mt-3 flex max-w-3xl items-center justify-between gap-3 rounded-md border border-slate-700/60 bg-slate-800/40 px-3 py-2 text-xs text-slate-300">
          <span>
            Showing cached entries (server unavailable). Saved{' '}
            {new Date(cachedFrom).toLocaleTimeString(undefined, {
              hour: 'numeric',
              minute: '2-digit',
            })}
            .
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

      {/*
        Capture root for the image export (#131). The DiaryExportMenu
        walks this subtree for the first descendant with overflow-y:auto
        (the inner DayView / RangeView scroll container) and un-clips
        it for the duration of the html-to-image render. The wrapper
        itself stays min-h-0 + flex-1 so the layout shape is identical
        to before.
      */}
      <div ref={exportRef} className="flex min-h-0 flex-1 flex-col">
        {range === 'day' ? (
          <DayView
            entries={visibleEntries}
            totals={totals}
            loading={loading}
            error={error}
            isToday={isSameLocalDay(anchor, new Date())}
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
            loading={loading}
            error={error}
            onRetry={() => setRefetchTick((n) => n + 1)}
            offsetMinutes={offsetMinutes}
            range={range}
            from={local.from}
            to={local.to}
            dailyKcalTarget={settings.dailyKcal}
            onJumpToDay={(dateStr) => {
              // Construct a noon-local Date so DST edges / TZ math
              // don't accidentally land us on the prior day.
              const [y, m, d] = dateStr.split('-').map(Number)
              const target = new Date(y, (m ?? 1) - 1, d ?? 1, 12, 0, 0)
              setAnchor(target)
              setRange('day')
            }}
          />
        )}
      </div>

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
        // Touch target (#156): visible button stays 28px (h-7 w-7); the
        // invisible before: overlay extends the hit area 8px per side
        // → 44px minimum without changing the visual design.
        className="relative flex h-7 w-7 items-center justify-center rounded-md text-slate-400 before:absolute before:-inset-2 hover:bg-slate-800 hover:text-slate-200"
      >
        <ChevronLeft size={16} strokeWidth={1.75} />
      </button>
      <label className="relative">
        <span className="sr-only">Pick date</span>
        <span
          // #131c — was min-w-[7rem] unconditionally. On iPhone day
          // view, that pinned width plus the always-visible Export
          // label (#131c) overflowed the header. Day-view labels
          // ("Today"/"Yesterday"/"Jun 12") fit comfortably in 5.5rem
          // on mobile; restore the 7rem floor on sm+ so the desktop
          // header doesn't look cramped.
          className="block min-w-[5.5rem] rounded-md bg-slate-800/40 px-2.5 py-1 text-center text-xs font-medium text-slate-200 sm:min-w-[7rem]"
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
        // Touch target (#156) — same before: overlay trick as onPrev.
        className="relative flex h-7 w-7 items-center justify-center rounded-md text-slate-400 before:absolute before:-inset-2 hover:bg-slate-800 hover:text-slate-200"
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
  isToday,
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
  isToday: boolean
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
        {/* Energy Balance — In/Out/Net dashboard. Today only: the card's
            burned/net figures are HealthKit "today" data, so showing it on a
            past day would mismatch the diary below it (#health Phase 3). */}
        {isToday && <EnergyBalanceCard rangeMode="today+averages" />}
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

/**
 * Per-day summary view used by week + month tabs (devnote #129).
 *
 * Joe asked for kcal + macro totals per day, NOT the meal-level
 * breakdown. Each row is a single day. Tap drills into the Day
 * view at that date (onJumpToDay → setRange('day') + setAnchor).
 *
 * Header card shows period-wide aggregates: total, average per
 * logged day, deficit/surplus, days-logged ratio. Aggregation
 * logic lives in src/lib/diary-aggregate.ts so the upcoming
 * #125 reports can reuse it.
 */
function RangeView({
  entries,
  loading,
  error,
  onRetry,
  offsetMinutes,
  range,
  from,
  to,
  dailyKcalTarget,
  onJumpToDay,
}: {
  entries: FoodEntry[]
  loading: boolean
  error: string | null
  onRetry: () => void
  offsetMinutes: number
  range: Range
  from: string
  to: string
  dailyKcalTarget: number
  onJumpToDay: (date: string) => void
}) {
  const rollup = useMemo(
    () => aggregateByLocalDay(entries, offsetMinutes, { from, to }, dailyKcalTarget),
    [entries, offsetMinutes, from, to, dailyKcalTarget],
  )
  // Newest first — Joe's spec.
  const orderedDays = useMemo(() => rollup.days.slice().reverse(), [rollup.days])
  const noEntriesYet = rollup.daysWithEntries === 0

  // Deficit sign convention: positive = under target across the
  // whole period (good if user is trying to lose). Render emerald
  // for under, rose for over, slate when basically flat (±100 over
  // the entire period is noise).
  const periodDeficitTone =
    rollup.totalDeficit > 100
      ? 'text-emerald-400'
      : rollup.totalDeficit < -100
        ? 'text-rose-400'
        : 'text-slate-300'
  const deficitLabel = rollup.totalDeficit >= 0 ? 'deficit' : 'surplus'
  const deficitAbs = Math.abs(Math.round(rollup.totalDeficit))

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 md:px-6">
      <div className="mx-auto max-w-3xl space-y-4">
        {/* Period summary card: total / avg / deficit / days-logged.
            Compact 4-stat grid that fits one row on most viewports
            and stacks 2x2 on narrow phones. */}
        <div className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-5">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">
            {range === 'week' ? 'Week summary' : 'Month summary'} · {rollup.daysWithEntries} of {rollup.totalDays} days logged
          </div>
          <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <RangeStat
              label="Total"
              value={Math.round(rollup.totalCalories).toLocaleString()}
              unit="kcal"
            />
            <RangeStat
              label="Avg / logged day"
              value={Math.round(rollup.avgCalories).toLocaleString()}
              unit="kcal"
              muted={rollup.daysWithEntries === 0}
            />
            <RangeStat
              label={`Period ${deficitLabel}`}
              value={deficitAbs.toLocaleString()}
              unit="kcal"
              tone={periodDeficitTone}
            />
            <RangeStat
              label="Avg P / C / F"
              value={`${Math.round(rollup.avgProtein)} · ${Math.round(rollup.avgCarbs)} · ${Math.round(rollup.avgFat)}`}
              unit="g"
              muted={rollup.daysWithEntries === 0}
            />
          </div>
        </div>

        {loading && entries.length === 0 && !error && <SkeletonList count={4} />}
        {error && <ErrorBanner message={error} onRetry={onRetry} />}

        {!loading && noEntriesYet && !error && (
          <div className="rounded-md border border-dashed border-slate-800 px-4 py-10 text-center text-xs text-slate-500">
            No entries logged this {range}. Head to{' '}
            <span className="font-medium text-slate-300">Chat</span> to log something.
          </div>
        )}

        {/* Per-day rows. Always renders one row per calendar day,
            even when empty, so the user sees the full ladder of
            the week / month at a glance. */}
        <ul className="space-y-1.5">
          {orderedDays.map((day) => (
            <li key={day.date}>
              <DayRollupRow
                day={day}
                range={range}
                dailyKcalTarget={dailyKcalTarget}
                onTap={() => onJumpToDay(day.date)}
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/**
 * Single per-day row in the range view (#129). Whole row is
 * tappable — drills into Day view for that date.
 */
function DayRollupRow({
  day,
  range,
  dailyKcalTarget,
  onTap,
}: {
  day: DayRollup
  range: Range
  dailyKcalTarget: number
  onTap: () => void
}) {
  const isEmpty = day.count === 0
  // Per-day tone: same thresholds as the period card (small
  // |diff| stays neutral so noisy ±5 kcal misses don't shout).
  // For an empty day stay neutral too — no judgement on days the
  // user simply hasn't logged yet.
  const tone = isEmpty
    ? 'text-slate-500'
    : day.calories > dailyKcalTarget + 100
      ? 'text-rose-400'
      : day.calories < dailyKcalTarget - 100
        ? 'text-emerald-400'
        : 'text-slate-100'
  const diff = day.calories - dailyKcalTarget
  const diffLabel = isEmpty ? '—' : diff >= 0 ? `+${Math.round(diff)}` : `${Math.round(diff)}`
  return (
    <button
      type="button"
      onClick={onTap}
      className="block w-full rounded-md border border-slate-800/60 bg-slate-900/40 px-3 py-2.5 text-left transition-colors hover:border-slate-700 hover:bg-slate-900/70"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-slate-200">
          {formatDayLabel(day.date, range)}
        </span>
        <span className="flex items-baseline gap-1.5 font-mono text-sm tabular-nums">
          <span className={tone}>{isEmpty ? '—' : Math.round(day.calories).toLocaleString()}</span>
          {!isEmpty && <span className="text-[10px] text-slate-600">/ {dailyKcalTarget}</span>}
          {!isEmpty && (
            <span className={`text-[10px] ${diff >= 0 ? 'text-rose-400/80' : 'text-emerald-400/80'}`}>
              {diffLabel}
            </span>
          )}
        </span>
      </div>
      {!isEmpty && (
        <div className="mt-1 text-[11px] tabular-nums text-slate-500">
          <span className="text-emerald-400/80">P{Math.round(day.protein)}</span>
          <span className="mx-1 text-slate-700">·</span>
          <span className="text-amber-400/80">C{Math.round(day.carbs)}</span>
          <span className="mx-1 text-slate-700">·</span>
          <span className="text-sky-400/80">F{Math.round(day.fat)}</span>
          <span className="mx-1.5 text-slate-700">·</span>
          <span className="text-slate-500">
            {day.count} {day.count === 1 ? 'entry' : 'entries'}
          </span>
        </div>
      )}
      {isEmpty && (
        <div className="mt-1 text-[11px] italic text-slate-600">no entries</div>
      )}
    </button>
  )
}

/**
 * Format the YYYY-MM-DD date string for a day-row header. Week
 * view leads with weekday (e.g. "Mon · May 27") since the row's
 * day-of-week is the primary cue; month view skips the weekday
 * since 28-31 rows reading "Mon Tue Wed…" gets noisy.
 */
function formatDayLabel(yyyyMmDd: string, range: Range): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number)
  const dt = new Date(y, (m ?? 1) - 1, d ?? 1, 12, 0, 0)
  if (range === 'week') {
    return dt.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    })
  }
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/**
 * Period-summary stat tile used by the RangeView header card.
 * value already formatted by the caller (so locale-thousands and
 * macro joining stay close to their domain logic).
 */
function RangeStat({
  label,
  value,
  unit,
  tone,
  muted,
}: {
  label: string
  value: string
  unit: string
  tone?: string
  muted?: boolean
}) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-slate-600">{label}</div>
      <div className="mt-1 flex items-baseline gap-1.5">
        <span
          className={`font-mono text-lg font-semibold tabular-nums ${
            tone ?? (muted ? 'text-slate-500' : 'text-slate-100')
          }`}
        >
          {value}
        </span>
        <span className="text-[10px] text-slate-600">{unit}</span>
      </div>
    </div>
  )
}
