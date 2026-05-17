import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus, Image as ImageIcon } from 'lucide-react'
import type { Meal, NocoAttachmentMeta } from '../lib/types'
import { deleteMeal, listMeals } from '../lib/api'
import { reportError } from '../lib/errorReporter'
import { PageHeader } from '../components/PageHeader'
import { Dropdown, type DropdownOption } from '../components/Dropdown'
import { MealDetailModal } from '../components/MealDetailModal'
import { MealFormModal } from '../components/MealFormModal'
import { SwipeableRow } from '../components/SwipeableRow'
import { SkeletonList } from '../components/Skeleton'
import { ErrorBanner } from '../components/ErrorBanner'

type SortMode = 'recent' | 'usage'

const SORT_OPTIONS: DropdownOption[] = [
  { value: 'recent', label: 'Recent' },
  { value: 'usage', label: 'Most Logged' },
]

/**
 * Saved-meals list (devnote #55). Default sort = recency; toggle to
 * "most logged" surfaces the user's actually-used patterns.
 *
 * Tap a row → detail modal (read-only) with Edit / Delete / Log CTA.
 * "Log This Meal" routes to /chat with a draft message — the user can
 * tweak the language (add "with extra avocado") before sending. The AI
 * resolves the draft to a log_saved_meal call via the saved-meals
 * context already injected into the system prompt.
 */
export function MealsPage() {
  const navigate = useNavigate()
  const [meals, setMeals] = useState<Meal[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sort, setSort] = useState<SortMode>('recent')
  const [query, setQuery] = useState('')
  /**
   * Debounced echo of `query` used as the actual fetch input. Without
   * this, every keystroke spawned a listMeals call — a ~10-letter search
   * was easily enough to hit NocoDB Cloud's free-tier rate limit and
   * surface a ThrottlerException (devnote #64). 250ms covers normal
   * typing while still feeling immediate.
   */
  const [debouncedQuery, setDebouncedQuery] = useState('')
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 250)
    return () => window.clearTimeout(t)
  }, [query])
  const [detail, setDetail] = useState<Meal | null>(null)
  const [editing, setEditing] = useState<Meal | null>(null)
  const [creating, setCreating] = useState(false)
  /**
   * Single-row-open-at-a-time state for the iOS-style swipe gestures
   * (devnote #60). Tracks which meal id is currently revealed and on
   * which side; opening any other row collapses this one.
   */
  const [swipeOpen, setSwipeOpen] = useState<{ id: number; side: 'left' | 'right' } | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const rows = await listMeals({ sort, query: debouncedQuery.trim() || undefined })
      setMeals(rows)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      // Auto-report unless this is the configurable env-var-missing
      // case — that's a deployment setup issue, not a bug (#79).
      if (!isMealsTableNotConfigured(msg)) {
        void reportError(msg, {
          component: 'meals',
          detail: { flow: 'list-meals', sort, query: debouncedQuery },
        })
      }
    } finally {
      setLoading(false)
    }
  }, [sort, debouncedQuery])

  useEffect(() => {
    // Fire-and-forget refetch on filter/sort/query change. setState
    // happens asynchronously inside `reload`; the lint rule still flags
    // the call from the effect body. Same pattern DevNotesPanel uses.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload()
  }, [reload])

  async function handleDelete(meal: Meal) {
    if (!meal.Id) return
    // Close the swipe-revealed row regardless of confirm outcome so the
    // user isn't left with an open red Delete button after cancelling
    // (devnote #60 spec).
    setSwipeOpen(null)
    if (
      !confirm(
        `Delete this meal? This won't affect any food entries already logged from it.\n\n"${meal.Title}"`,
      )
    ) {
      return
    }
    setDetail(null)
    try {
      await deleteMeal(meal.Id)
      setMeals((cur) => cur.filter((m) => m.Id !== meal.Id))
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      void reportError(msg, {
        component: 'meals',
        detail: { flow: 'delete-meal', mealId: meal.Id },
      })
    }
  }

  function handleLog(meal: Meal) {
    // Drop a draft into sessionStorage and navigate to chat. The Chat
    // page's send-input picks it up on mount and pre-fills. The user can
    // tweak ("with extra avocado", "double portion") before sending —
    // the AI resolves the resulting message to a log_saved_meal call via
    // the saved-meals context in the system prompt.
    try {
      sessionStorage.setItem('chat_draft', `Log my ${meal.Title}.`)
    } catch {
      // ignore storage failures
    }
    setDetail(null)
    setSwipeOpen(null)
    navigate('/')
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Meals">
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search saved meals"
            className="min-w-0 flex-1 rounded-md border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
          />
          {/*
            Sort dropdown (devnote #58) — same custom <Dropdown>
            component the Settings model picker uses. Two options:
            Recent (default) and Most Logged. We considered a third
            "All" option but it would just expose database-insertion
            order, not a meaningful state for the user.
          */}
          <div className="shrink-0">
            <Dropdown
              value={sort}
              options={SORT_OPTIONS}
              onChange={(v) => setSort(v as SortMode)}
              ariaLabel="Sort saved meals"
              size="compact"
              width="auto"
            />
          </div>
        </div>
      </PageHeader>

      <div className="flex-1 overflow-y-auto px-3 py-3 md:px-6">
        <div className="mx-auto max-w-3xl">
          {loading && meals.length === 0 && !error && <SkeletonList count={5} />}
          {error && isMealsTableNotConfigured(error) ? (
            // Special-case the missing-env-var error so Joe (or anyone)
            // sees something actionable instead of a raw 500. The fix is
            // adding NOCODB_TABLEID_MEALS to Vercel — devnote #56. No
            // Retry button here — refetch won't fix a deployment-
            // config issue.
            <div className="rounded-md border border-amber-900/60 bg-amber-950/30 px-4 py-4 text-sm text-amber-200">
              <div className="font-semibold">Saved Meals isn't configured for this deploy.</div>
              <p className="mt-1.5 text-xs text-amber-200/80">
                Add this environment variable in your Vercel project (Project →
                Settings → Environment Variables), then redeploy:
              </p>
              <pre className="mt-2 overflow-x-auto rounded bg-slate-950/60 p-2 font-mono text-[11px] text-amber-100">
                NOCODB_TABLEID_MEALS=mjn77ylageas0m1
              </pre>
            </div>
          ) : error ? (
            <ErrorBanner message={error} onRetry={() => void reload()} />
          ) : null}
          {!loading && meals.length === 0 && !error && (
            <EmptyState onCreate={() => setCreating(true)} hasQuery={query.trim().length > 0} />
          )}
          {meals.length > 0 && (
            <ul className="divide-y divide-slate-800/40">
              {meals.map((m) => (
                <SwipeableRow
                  key={m.Id}
                  // Single open at a time — only THIS row's id matches
                  // swipeOpen.id when it's the open one. Any other state
                  // shape resolves to null here so the row stays closed.
                  isOpen={swipeOpen != null && swipeOpen.id === m.Id ? swipeOpen.side : null}
                  onOpenChange={(side) => {
                    if (side && m.Id != null) {
                      setSwipeOpen({ id: m.Id, side })
                    } else if (swipeOpen?.id === m.Id) {
                      setSwipeOpen(null)
                    }
                  }}
                  // Tap reveals → fire same flows the detail-modal CTAs use.
                  // Log routes to chat with a draft; Delete shows the confirm
                  // (parent closes the row before/after either way).
                  leftAction={{ onTap: () => handleLog(m) }}
                  rightAction={{ onTap: () => void handleDelete(m) }}
                >
                  <MealRow meal={m} onOpen={() => setDetail(m)} />
                </SwipeableRow>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/*
        FAB for creating a new meal — fixed-bottom-right. Lives ABOVE the
        bottom nav (which is in-flow at the bottom of the App shell).
        bottom-20 (80px) = nav h-16 (64px) + 16px clearance — keeps
        proportions after #46's nav-height shrink. Hidden when any
        modal is open so it doesn't sit over the modal backdrop.
      */}
      {!detail && !editing && !creating && (
        <button
          type="button"
          onClick={() => setCreating(true)}
          aria-label="New saved meal"
          className="fixed bottom-20 right-4 z-30 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-900 shadow-lg ring-1 ring-slate-700 hover:bg-white"
        >
          <Plus size={20} strokeWidth={2} />
        </button>
      )}

      {detail && (
        <MealDetailModal
          meal={detail}
          onClose={() => setDetail(null)}
          onEdit={(m) => {
            setDetail(null)
            setEditing(m)
          }}
          onDelete={handleDelete}
          onLog={handleLog}
        />
      )}
      {editing && (
        <MealFormModal
          meal={editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            // Splice the server's response into local state instead
            // of re-fetching the whole list (devnote #83 batch 2).
            // Saves a NocoDB list call (rate-limit friendly) and
            // makes the edit feel instant. Falls back to a full
            // reload only if the meal's Id is missing for some
            // reason (defensive — shouldn't happen).
            setEditing(null)
            if (saved.Id != null) {
              setMeals((cur) => cur.map((m) => (m.Id === saved.Id ? saved : m)))
            } else {
              void reload()
            }
          }}
        />
      )}
      {creating && (
        <MealFormModal
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            // Prepend the new meal to the list — same rationale as
            // the edit branch above. Recent sort = front of list.
            setCreating(false)
            if (saved.Id != null) {
              setMeals((cur) => [saved, ...cur])
            } else {
              void reload()
            }
          }}
        />
      )}
    </div>
  )
}

function MealRow({ meal, onOpen }: { meal: Meal; onOpen: () => void }) {
  const photoCount = countPhotos(meal.Photos)
  const firstPhotoUrl = useMemo(() => {
    const arr = parsePhotos(meal.Photos)
    return arr[0]?.signedUrl ?? arr[0]?.url ?? null
  }, [meal.Photos])
  const desc = (meal.Description ?? '').trim()
  const briefDesc = desc
    .replace(/\*+/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 90)
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-3 py-3 text-left transition-colors hover:bg-slate-900/40"
      >
        {firstPhotoUrl ? (
          <img
            src={firstPhotoUrl}
            alt=""
            loading="lazy"
            className="h-12 w-12 shrink-0 rounded-md object-cover ring-1 ring-slate-800"
          />
        ) : (
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md border border-slate-800 bg-slate-900/40 text-slate-700">
            <ImageIcon size={16} strokeWidth={1.5} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-slate-100">{meal.Title}</div>
          {briefDesc && (
            <div className="mt-0.5 truncate text-[12px] text-slate-500">{briefDesc}</div>
          )}
          <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
            {Math.round(meal.Calories ?? 0)} kcal · P{Math.round(meal.Protein ?? 0)} · C
            {Math.round(meal.Carbs ?? 0)} · F{Math.round(meal.Fat ?? 0)}
            {photoCount > 1 ? ` · ${photoCount} photos` : ''}
          </div>
        </div>
        {typeof meal.UsageCount === 'number' && meal.UsageCount > 0 && (
          <span className="shrink-0 rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] tabular-nums text-slate-300">
            {meal.UsageCount}×
          </span>
        )}
      </button>
    </li>
  )
}

function EmptyState({ onCreate, hasQuery }: { onCreate: () => void; hasQuery: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-slate-800 px-4 py-10 text-center">
      <div className="text-sm text-slate-400">
        {hasQuery ? 'No matches.' : 'No saved meals yet.'}
      </div>
      <p className="max-w-xs text-xs text-slate-600">
        Save your usual lunches / breakfasts / snacks here, then log them in one tap or
        with the AI ("log my usual salad").
      </p>
      <button
        type="button"
        onClick={onCreate}
        className="rounded-md bg-slate-100 px-4 py-1.5 text-sm font-medium text-slate-900 hover:bg-white"
      >
        Create Meal
      </button>
    </div>
  )
}

function parsePhotos(raw: Meal['Photos']): NocoAttachmentMeta[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw as NocoAttachmentMeta[]
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as NocoAttachmentMeta[]) : []
    } catch {
      return []
    }
  }
  return []
}

function countPhotos(raw: Meal['Photos']): number {
  return parsePhotos(raw).length
}

/**
 * Match the specific server-side env-var-missing error so we can show
 * a friendly setup pane instead of a raw 500 (devnote #56). The error
 * shape comes from api/_lib/nocodb.ts `env()` which throws
 * `${NAME} not configured`.
 */
function isMealsTableNotConfigured(message: string): boolean {
  return /NOCODB_TABLEID_MEALS\s+not\s+configured/i.test(message)
}
