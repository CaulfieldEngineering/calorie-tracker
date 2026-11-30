import { useCallback, useEffect, useMemo, useState } from 'react'
import { Scale, Trash2 } from 'lucide-react'
import { addWeight, deleteWeight, listWeights, type WeightRow } from '../lib/api'

/**
 * Weight log + trend (Settings). Readings come from the server's WeightSamples:
 * typed here, sent by Claude (cal.mjs weight add), or uploaded from Apple Health.
 */
function localDay(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function Trend({ rows }: { rows: WeightRow[] }) {
  const pts = useMemo(() => [...rows].reverse().slice(-60), [rows])
  if (pts.length < 2) return null
  const w = 300
  const h = 70
  const ys = pts.map((r) => r.lbs)
  const lo = Math.min(...ys)
  const hi = Math.max(...ys)
  const span = hi - lo || 1
  const path = pts
    .map((r, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 6 - ((r.lbs - lo) / span) * (h - 12)).toFixed(1)}`)
    .join(' ')
  return (
    <div className="mt-3">
      <svg viewBox={`0 0 ${w} ${h}`} className="h-16 w-full" role="img" aria-label="Weight trend">
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2" className="text-sky-400" />
      </svg>
      <div className="flex justify-between text-[11px] tabular-nums text-slate-500">
        <span>{lo.toFixed(1)} lb low</span>
        <span>{hi.toFixed(1)} lb high</span>
      </div>
    </div>
  )
}

export function WeightCard() {
  const [rows, setRows] = useState<WeightRow[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [lbs, setLbs] = useState('')
  const [day, setDay] = useState(localDay())
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setRows(await listWeights())
      setErr(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const add = async () => {
    const n = Number(lbs)
    if (!Number.isFinite(n) || n < 40 || n > 900) return
    setBusy(true)
    try {
      await addWeight({ date: day, lbs: n, source: 'app' })
      setLbs('')
      await load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const latest = rows[0]
  const dayOf = (iso: string) => iso.slice(0, 10)
  return (
    <section className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 sm:p-5">
      <div className="flex items-center gap-2">
        <Scale className="h-4 w-4 text-slate-400" aria-hidden />
        <h2 className="text-sm font-semibold tracking-tight text-slate-100">Weight</h2>
        {latest && (
          <span className="ml-auto text-sm tabular-nums text-slate-300">
            {latest.lbs.toFixed(1)} lb <span className="text-slate-500">{dayOf(latest.Date)}</span>
          </span>
        )}
      </div>
      {err && <p className="mt-2 text-xs text-red-400">{err}</p>}
      <Trend rows={rows} />
      <div className="mt-3 flex items-end gap-2">
        <label className="flex flex-col gap-1 text-[11px] uppercase tracking-wide text-slate-500">
          Day
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200" />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-[11px] uppercase tracking-wide text-slate-500">
          Weight (lb)
          <input inputMode="decimal" value={lbs} onChange={(e) => setLbs(e.target.value)} placeholder="e.g. 214.6" className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200" />
        </label>
        <button type="button" disabled={busy || !lbs} onClick={() => void add()} className="rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40">
          Log
        </button>
      </div>
      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-800/60 text-sm">
          {rows.slice(0, 8).map((r) => (
            <li key={r.Id} className="flex items-center gap-2 py-1.5">
              <span className="tabular-nums text-slate-400">{dayOf(r.Date)}</span>
              <span className="tabular-nums text-slate-100">{r.lbs.toFixed(1)} lb</span>
              <span className="truncate text-xs text-slate-500">{r.Source ?? ''}</span>
              <button
                type="button"
                aria-label="Delete this reading"
                onClick={() => void deleteWeight(r.Id).then(load)}
                className="ml-auto text-slate-500 hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {rows.length === 0 && !err && <p className="mt-3 text-xs text-slate-500">No readings yet.</p>}
    </section>
  )
}
