import { useEffect, useMemo, useState } from 'react'
import type { FoodEntry } from '../lib/types'
import { listEntries } from '../lib/api'
import { PageHeader } from '../components/PageHeader'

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
      <PageHeader title="Diary">
        <div className="flex gap-1">
          {(['today', 'week', 'month'] as Range[]).map((r) => (
            <button
              key={r}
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
      </PageHeader>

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
              <Macro label="Protein" value={totals.protein} />
              <Macro label="Carbs" value={totals.carbs} />
              <Macro label="Fat" value={totals.fat} />
            </div>
          </div>

          {loading && <div className="text-xs text-slate-500">Loading…</div>}
          {error && (
            <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {!loading && entries.length === 0 && !error && (
            <div className="rounded-md border border-dashed border-slate-800 px-4 py-10 text-center text-xs text-slate-500">
              No entries yet. Log something in Chat.
            </div>
          )}

          <ul className="space-y-2">
            {entries.map((e) => (
              <li
                key={e.Id}
                className="rounded-md border border-slate-800/60 bg-slate-900/40 p-3"
              >
                <div className="flex items-center justify-between gap-3 text-[11px] uppercase tracking-wide text-slate-500">
                  <span>
                    {formatWhen(e.DateTime)} · {e.Meal}
                  </span>
                  <span className="font-mono tabular-nums text-slate-300">
                    {Math.round(e.Calories ?? 0)} kcal
                  </span>
                </div>
                <div className="mt-1 text-sm text-slate-100">{e.Description}</div>
                <div className="mt-1 text-[11px] text-slate-500">
                  P {Math.round(e.Protein_g ?? 0)}g · C {Math.round(e.Carbs_g ?? 0)}g · F{' '}
                  {Math.round(e.Fat_g ?? 0)}g
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

function Macro({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-slate-600">{label}</div>
      <div className="font-mono text-sm tabular-nums text-slate-200">{Math.round(value)}g</div>
    </div>
  )
}
