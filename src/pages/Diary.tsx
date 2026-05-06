import { useEffect, useMemo, useState } from 'react'
import type { FoodEntry } from '../lib/types'
import { listEntries } from '../lib/api'

type Range = 'today' | 'week' | 'month'

function rangeBounds(range: Range): { from: string; to: string } {
  const now = new Date()
  const to = now.toISOString().slice(0, 10)
  const start = new Date(now)
  if (range === 'week') start.setDate(now.getDate() - 6)
  else if (range === 'month') start.setDate(now.getDate() - 29)
  return { from: start.toISOString().slice(0, 10), to }
}

function formatWhen(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T'))
  if (isNaN(d.getTime())) return iso
  const date = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return `${date} · ${time}`
}

export function DiaryPage() {
  const [range, setRange] = useState<Range>('today')
  const [entries, setEntries] = useState<FoodEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    listEntries(rangeBounds(range))
      .then((rows) => {
        if (!cancelled) setEntries(rows)
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [range])

  const totals = useMemo(() => {
    return entries.reduce(
      (acc, e) => ({
        calories: acc.calories + (e.Calories ?? 0),
        protein: acc.protein + (e.Protein_g ?? 0),
        carbs: acc.carbs + (e.Carbs_g ?? 0),
        fat: acc.fat + (e.Fat_g ?? 0),
      }),
      { calories: 0, protein: 0, carbs: 0, fat: 0 },
    )
  }, [entries])

  return (
    <div className="flex h-full flex-col">
      <header className="safe-top border-b border-slate-800 bg-slate-950/80 px-4 py-3 backdrop-blur">
        <h1 className="text-base font-semibold">Diary</h1>
        <div className="mt-2 flex gap-2">
          {(['today', 'week', 'month'] as Range[]).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`rounded-full px-3 py-1 text-xs capitalize ${
                range === r ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3 py-3">
        <div className="mx-auto max-w-2xl space-y-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
            <div className="text-xs uppercase tracking-wide text-slate-500">Totals</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-3xl font-semibold">{Math.round(totals.calories)}</span>
              <span className="text-sm text-slate-400">kcal</span>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 text-xs text-slate-400">
              <div>P {Math.round(totals.protein)}g</div>
              <div>C {Math.round(totals.carbs)}g</div>
              <div>F {Math.round(totals.fat)}g</div>
            </div>
          </div>

          {loading && <div className="text-sm text-slate-500">Loading…</div>}
          {error && <div className="rounded-lg bg-red-950 px-3 py-2 text-xs text-red-300">{error}</div>}

          {!loading && entries.length === 0 && !error && (
            <div className="rounded-xl border border-dashed border-slate-800 px-4 py-8 text-center text-sm text-slate-500">
              No entries yet. Head over to Chat to log something.
            </div>
          )}

          <ul className="space-y-2">
            {entries.map((e) => (
              <li key={e.Id} className="rounded-xl border border-slate-800 bg-slate-900 p-3">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>{formatWhen(e.DateTime)} · {e.Meal}</span>
                  <span>{Math.round(e.Calories ?? 0)} kcal</span>
                </div>
                <div className="mt-1 text-sm text-slate-100">{e.Description}</div>
                <div className="mt-1 text-xs text-slate-500">
                  P {Math.round(e.Protein_g ?? 0)}g · C {Math.round(e.Carbs_g ?? 0)}g · F {Math.round(e.Fat_g ?? 0)}g
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
