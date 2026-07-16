import { useEffect, useState } from 'react'
import { Activity, Check, EyeOff, Info, RotateCcw } from 'lucide-react'
import { SwipeableRow } from './SwipeableRow'
import { useWorkouts } from '../lib/health/useWorkouts'
import type { Cluster, Workout } from '../lib/health/workouts'

/**
 * Diary DAY view — discrete workouts contributing to Active energy, with
 * duplicate handling. Cross-source duplicates (e.g. the same run from Apple
 * Watch + Strava) auto-collapse into one row that counts the highest-fidelity
 * source; a "N sources" badge expands to switch the counted source or split the
 * cluster. Swipe-left ignores a row — it stays in place, greyed out with an
 * "Ignored" chip (not counted toward Out), and swipe-left again reveals Restore.
 * Self-hides when the day has nothing. DAY only.
 *
 * Real data needs the native HealthKit build + sync; ?workoutDemo=1 seeds a day
 * with a planted duplicate so the UX is reviewable on web.
 */
function formatTime(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true })
}

const src = (w: Workout) => w.sourceApp ?? 'Unknown'

export function ActivitySection() {
  const data = useWorkouts()
  const [openId, setOpenId] = useState<string | null>(null)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [showAmbientInfo, setShowAmbientInfo] = useState(false)
  const [snack, setSnack] = useState<{ id: string; name: string } | null>(null)

  useEffect(() => {
    if (!snack) return
    const t = setTimeout(() => setSnack(null), 5000)
    return () => clearTimeout(t)
  }, [snack])

  if (!data.hasData) return null

  function ignoreCluster(c: Cluster) {
    setOpenId(null)
    data.ignore(c.primary.id)
    setSnack({ id: c.primary.id, name: c.primary.activityName })
  }

  function restoreCluster(c: Cluster) {
    setOpenId(null)
    data.restore(c.primary.id)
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
        {data.clusters.map((c) => {
          const multi = c.duplicates.length > 0
          const expanded = expandedKey === c.key
          const ignored = c.userIgnored
          return (
            <SwipeableRow
              key={c.key}
              isOpen={openId === c.primary.id ? 'right' : null}
              onOpenChange={(side) => setOpenId(side ? c.primary.id : null)}
              hideLeftAction
              rightAction={
                ignored
                  ? {
                      label: 'Restore',
                      Icon: RotateCcw,
                      className: 'bg-emerald-700 hover:bg-emerald-600 text-emerald-50',
                      onTap: () => restoreCluster(c),
                    }
                  : {
                      label: 'Ignore',
                      Icon: EyeOff,
                      className: 'bg-rose-700 hover:bg-rose-600 text-rose-50',
                      onTap: () => ignoreCluster(c),
                    }
              }
            >
              <div className={`px-3 py-2 ${ignored ? 'opacity-60' : ''}`}>
                {/* Line 1 — the essentials, so the name never fights for space:
                    time · name (takes the row) · kcal. Duration + source detail
                    move to the meta line below. */}
                <div className="flex items-baseline gap-2.5 text-sm">
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-500">
                    {formatTime(c.primary.startAt)}
                  </span>
                  <span
                    className={`min-w-0 flex-1 truncate ${ignored ? 'text-slate-400' : 'text-slate-200'}`}
                  >
                    {c.primary.activityName}
                  </span>
                  {ignored && (
                    <span className="shrink-0 rounded bg-slate-800 px-1 py-0.5 text-[8px] uppercase tracking-wide text-slate-500">
                      Ignored
                    </span>
                  )}
                  <span
                    className={`shrink-0 text-right font-mono text-xs tabular-nums ${
                      ignored ? 'text-slate-600 line-through' : 'text-slate-300'
                    }`}
                  >
                    {Math.round(c.primary.activeKcal)} kcal
                  </span>
                </div>

                {/* Line 2 — meta: duration, the sources pill (expand toggle),
                    and the dedup summary. Wraps on narrow screens. */}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-600">
                  <span className="tabular-nums">{Math.round(c.primary.durationMin)} min</span>
                  {multi && !ignored && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setExpandedKey(expanded ? null : c.key)
                      }}
                      className="shrink-0 rounded-full bg-slate-800 px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-slate-400 hover:text-slate-200"
                    >
                      {c.members.length} sources
                    </button>
                  )}
                  {multi && !ignored && !expanded && (
                    <span>
                      Counted: {src(c.primary)} · Also seen: {c.duplicates.map(src).join(', ')}
                    </span>
                  )}
                </div>

                {multi && !ignored && expanded && (
                  <div className="mt-2 space-y-1 rounded-md bg-slate-950/50 p-2">
                    {c.members.map((m) => {
                      const isPrimary = m.id === c.primary.id
                      return (
                        <div key={m.id} className="flex items-center justify-between gap-2 text-[11px]">
                          <span
                            className={`flex min-w-0 items-center gap-1.5 ${isPrimary ? 'text-slate-200' : 'text-slate-500'}`}
                          >
                            {isPrimary && (
                              <Check size={11} strokeWidth={2} className="shrink-0 text-emerald-400" />
                            )}
                            <span className="truncate">{src(m)}</span>
                            <span className="shrink-0 font-mono tabular-nums text-slate-600">
                              {Math.round(m.activeKcal)} kcal
                            </span>
                          </span>
                          {isPrimary ? (
                            <span className="shrink-0 text-[9px] uppercase tracking-wide text-emerald-400">
                              Counted
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                data.setPrimary(c.key, m.id)
                              }}
                              className="shrink-0 text-slate-400 hover:text-slate-100"
                            >
                              Count this
                            </button>
                          )}
                        </div>
                      )
                    })}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setExpandedKey(null)
                        data.unmerge(c.key)
                      }}
                      className="mt-1 text-[10px] text-slate-500 underline decoration-slate-700 hover:text-slate-300"
                    >
                      Treat as separate workouts
                    </button>
                  </div>
                )}
              </div>
            </SwipeableRow>
          )
        })}

        {data.ambient > 0 && (
          <li className="bg-slate-950">
            <div className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="w-16 shrink-0" />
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
