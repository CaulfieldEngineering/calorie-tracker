import type { DevNote, FoodEntry, ToolResult } from '../lib/types'

const ACTION_STYLE: Record<string, { label: string; ring: string; icon: string }> = {
  logged: { label: 'Logged', ring: 'border-l-emerald-500', icon: '✓' },
  updated: { label: 'Updated', ring: 'border-l-amber-500', icon: '✎' },
  deleted: { label: 'Deleted', ring: 'border-l-rose-500', icon: '✕' },
}

const DEVNOTE_ICON: Record<string, string> = { bug: '🐛', feature: '💡', note: '📝' }

interface Props {
  toolName: string
  result: ToolResult
}

export function EventCard({ toolName, result }: Props) {
  if (!result.ok || !result.action) {
    return (
      <div className="rounded-xl border border-rose-900 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
        {toolName} failed: {result.error ?? 'unknown error'}
      </div>
    )
  }

  const action = result.action
  if (action === 'listed') return null

  if (action === 'devnote' && result.devnote) {
    const n = result.devnote as DevNote
    return (
      <div className="rounded-xl border border-slate-800 border-l-4 border-l-sky-500 bg-slate-900 px-3 py-2">
        <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wide text-slate-400">
          <span>{DEVNOTE_ICON[n.Type] ?? '•'}</span>
          <span>Logged dev note</span>
          <span className="text-slate-600">·</span>
          <span>{n.Type}</span>
          <span className="text-slate-600">·</span>
          <span>{n.Severity}</span>
        </div>
        <div className="mt-1 text-sm text-slate-100">{n.Title}</div>
      </div>
    )
  }

  const style = ACTION_STYLE[action]
  const entry = (action === 'deleted' ? result.before : result.entry) as FoodEntry | undefined
  if (!entry) return null

  const before = result.before as FoodEntry | undefined
  const calsChanged =
    action === 'updated' && before && Math.round(before.Calories ?? 0) !== Math.round(entry.Calories ?? 0)

  return (
    <div className={`rounded-xl border border-slate-800 ${style.ring} border-l-4 bg-slate-900 px-3 py-2`}>
      <div className="flex items-center justify-between text-[11px] uppercase tracking-wide text-slate-400">
        <span className="flex items-center gap-1.5">
          <span>{style.icon}</span>
          <span>{style.label}</span>
          <span className="text-slate-600">·</span>
          <span>{formatWhen(entry.DateTime)}</span>
          <span className="text-slate-600">·</span>
          <span>{entry.Meal}</span>
        </span>
        <span className="font-mono text-xs text-slate-300">
          {calsChanged && before ? (
            <>
              <span className="text-slate-500 line-through">{Math.round(before.Calories ?? 0)}</span>{' '}
              <span className="font-semibold text-slate-100">{Math.round(entry.Calories ?? 0)}</span>{' '}
              kcal
            </>
          ) : (
            <>
              <span className={action === 'deleted' ? 'line-through text-slate-500' : 'font-semibold text-slate-100'}>
                {Math.round(entry.Calories ?? 0)}
              </span>{' '}
              kcal
            </>
          )}
        </span>
      </div>
      <div className={`mt-1 text-sm ${action === 'deleted' ? 'text-slate-500 line-through' : 'text-slate-100'}`}>
        {entry.Description}
      </div>
      <div className="mt-0.5 text-[11px] text-slate-500">
        P {Math.round(entry.Protein_g ?? 0)}g · C {Math.round(entry.Carbs_g ?? 0)}g · F {Math.round(entry.Fat_g ?? 0)}g
        {entry.AI_Confidence ? <> · {entry.AI_Confidence} confidence</> : null}
      </div>
    </div>
  )
}

function formatWhen(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T'))
  if (isNaN(d.getTime())) return iso
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}
