import { useEffect, useState } from 'react'
import { Activity, ChevronDown, EyeOff, Info, RotateCcw } from 'lucide-react'
import { SwipeableRow } from './SwipeableRow'
import { useWorkouts, type WorkoutRow } from '../lib/health/useWorkouts'

/**
 * Diary DAY view — the discrete workouts contributing to Active energy, with
 * swipe-to-ignore. Sits below the Energy Balance card, above the meal log.
 * Ignoring a workout subtracts its kcal from the card's Out in real time (both
 * read the same ignore state + WORKOUTS_CHANGED event). Hidden entirely when the
 * day has no workouts and no ambient — no empty-state clutter. DAY only.
 *
 * Real workout data needs the native HealthKit build + sync; ?workoutDemo=1
 * seeds a demo day so the UX is reviewable on web.
 */
function formatTime(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

export function ActivitySection() {
  const data = useWorkouts()
  const [openId, setOpenId] = useState<string | null>(null)
  const [showIgnored, setShowIgnored] = useState(false)
  const [showAmbientInfo, setShowAmbientInfo] = useState(false)
  const [snack, setSnack] = useState<{ id: string; name: string } | null>(null)

  // Undo snackbar auto-dismiss (5s).
  useEffect(() => {
    if (!snack) return
    const t = setTimeout(() => setSnack(null), 5000)
    return () => clearTimeout(t)
  }, [snack])

  if (!data.hasData) return null

  const active = data.rows.filter((r) => !r.ignored)
  const ignoredRows = data.rows.filter((r) => r.ignored)

  function ignore(row: WorkoutRow) {
    setOpenId(null)
    data.ignore(row.id)
    setSnack({ id: row.id, name: row.activityName })
  }

  return (
    <section className="mb-3 rounded-lg border border-slate-800/60 bg-slate-900/40 p-4">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight text-slate-100">
          <Activity size={15} strokeWidth={1.75} /> Activity
        </h2>
        <span className="font-mono text-xs tabular-nums text-slate-400">
          {data.contributing} <span className="text-slate-600">kcal</span>
        </span>
      </div>

      <ul className="mt-3 divide-y divide-slate-800/40 overflow-hidden rounded-md">
        {active.map((row) => (
          <SwipeableRow
            key={row.id}
            isOpen={openId === row.id ? 'right' : null}
            onOpenChange={(side) => setOpenId(side ? row.id : null)}
            hideLeftAction
            rightAction={{
              label: 'Ignore',
              Icon: EyeOff,
              className: 'bg-rose-700 hover:bg-rose-600 text-rose-50',
              onTap: () => ignore(row),
            }}
          >
            <WorkoutRowView row={row} />
          </SwipeableRow>
        ))}

        {data.ambient > 0 && (
          <li className="bg-slate-950">
            <div className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="w-10 shrink-0" />
              <span className="flex min-w-0 flex-1 items-center gap-1 text-slate-300">
                Ambient activity
                <button
                  type="button"
                  aria-label="What is ambient activity?"
                  onClick={() => setShowAmbientInfo((v) => !v)}
                  className="text-slate-600 hover:text-slate-400"
                >
                  <Info size={12} strokeWidth={1.75} />
                </button>
              </span>
              <span className="w-16 shrink-0 text-right font-mono text-xs tabular-nums text-slate-300">
                {Math.round(data.ambient)} kcal
              </span>
            </div>
            {showAmbientInfo && (
              <p className="px-3 pb-2 text-[10px] leading-snug text-slate-600">
                Ambient = calories from background movement, not tied to a specific workout.
              </p>
            )}
          </li>
        )}
      </ul>

      {ignoredRows.length > 0 && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowIgnored((v) => !v)}
            className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-300"
          >
            <ChevronDown
              size={12}
              strokeWidth={1.75}
              className={`transition-transform ${showIgnored ? 'rotate-180' : ''}`}
            />
            Ignored ({ignoredRows.length})
          </button>
          {showIgnored && (
            <ul className="mt-1 divide-y divide-slate-800/30">
              {ignoredRows.map((row) => (
                <li key={row.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <span className="w-10 shrink-0 font-mono text-[11px] tabular-nums text-slate-600">
                    {formatTime(row.startAt)}
                  </span>
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-slate-500">
                    <span className="truncate">{row.activityName}</span>
                    <span className="shrink-0 rounded bg-slate-800 px-1 py-0.5 text-[8px] uppercase tracking-wide text-slate-500">
                      Ignored
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-slate-600 line-through">
                    {Math.round(row.activeKcal)} kcal
                  </span>
                  <button
                    type="button"
                    onClick={() => data.restore(row.id)}
                    className="flex shrink-0 items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300"
                  >
                    <RotateCcw size={11} strokeWidth={1.75} /> Restore
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {snack && (
        <div className="fixed inset-x-0 bottom-24 z-50 flex justify-center px-4">
          <div className="flex items-center gap-3 rounded-full bg-slate-800 px-4 py-2 text-xs text-slate-100 shadow-lg ring-1 ring-slate-700">
            <span className="truncate">Ignored {snack.name}</span>
            <button
              type="button"
              onClick={() => {
                data.restore(snack.id)
                setSnack(null)
              }}
              className="shrink-0 font-medium text-emerald-400"
            >
              Undo
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function WorkoutRowView({ row }: { row: WorkoutRow }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2 text-sm">
      <span className="w-10 shrink-0 font-mono text-[11px] tabular-nums text-slate-500">
        {formatTime(row.startAt)}
      </span>
      <span className="min-w-0 flex-1 truncate text-slate-200">{row.activityName}</span>
      <span className="shrink-0 text-[11px] tabular-nums text-slate-500">{Math.round(row.durationMin)} min</span>
      <span className="w-16 shrink-0 text-right font-mono text-xs tabular-nums text-slate-300">
        {Math.round(row.activeKcal)} kcal
      </span>
    </div>
  )
}
