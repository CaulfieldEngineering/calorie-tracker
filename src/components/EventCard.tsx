import { Bug, Check, FileText, Lightbulb, Pencil, Trash2 } from 'lucide-react'
import type { ComponentType } from 'react'
import type { DevNote, FoodEntry, ToolResult } from '../lib/types'

interface ActionStyle {
  label: string
  ring: string
  Icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>
  iconColor: string
}

const ACTION_STYLE: Record<string, ActionStyle> = {
  logged: { label: 'Logged', ring: 'border-l-emerald-500', Icon: Check, iconColor: 'text-emerald-500' },
  updated: { label: 'Updated', ring: 'border-l-amber-500', Icon: Pencil, iconColor: 'text-amber-500' },
  deleted: { label: 'Deleted', ring: 'border-l-rose-500', Icon: Trash2, iconColor: 'text-rose-500' },
}

const DEVNOTE_ICON: Record<string, ComponentType<{ size?: number; strokeWidth?: number; className?: string }>> = {
  bug: Bug,
  feature: Lightbulb,
  note: FileText,
}

interface Props {
  toolName: string
  result: ToolResult
}

export function EventCard({ toolName, result }: Props) {
  if (!result.ok || !result.action) {
    return (
      <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
        {toolName} failed: {result.error ?? 'unknown error'}
      </div>
    )
  }

  const action = result.action
  if (action === 'listed') return null

  if (action === 'devnote' && result.devnote) {
    const n = result.devnote as DevNote
    const Icon = DEVNOTE_ICON[n.Type] ?? FileText
    return (
      <div className="rounded-md border border-slate-800/60 border-l-2 border-l-sky-500 bg-slate-900/60 px-3 py-2">
        <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
          <Icon size={12} strokeWidth={1.75} className="text-sky-400" />
          <span>Logged dev note</span>
          <span className="text-slate-700">·</span>
          <span>{n.Type}</span>
          <span className="text-slate-700">·</span>
          <span>{n.Severity}</span>
        </div>
        <div className="mt-1 text-sm text-slate-100">{n.Title}</div>
      </div>
    )
  }

  const style = ACTION_STYLE[action]
  const entry = (action === 'deleted' ? result.before : result.entry) as FoodEntry | undefined
  if (!entry || !style) return null

  const before = result.before as FoodEntry | undefined
  const calsChanged =
    action === 'updated' && before && Math.round(before.Calories ?? 0) !== Math.round(entry.Calories ?? 0)

  return (
    <div className={`rounded-md border border-slate-800/60 ${style.ring} border-l-2 bg-slate-900/60 px-3 py-2`}>
      <div className="flex items-center justify-between text-[11px] uppercase tracking-wide text-slate-500">
        <span className="flex items-center gap-2">
          <style.Icon size={12} strokeWidth={1.75} className={style.iconColor} />
          <span>{style.label}</span>
          <span className="text-slate-700">·</span>
          <span>{formatWhen(entry.DateTime)}</span>
          <span className="text-slate-700">·</span>
          <span>{entry.Meal}</span>
        </span>
        <span className="font-mono text-xs tabular-nums text-slate-300">
          {calsChanged && before ? (
            <>
              <span className="text-slate-600 line-through">{Math.round(before.Calories ?? 0)}</span>{' '}
              <span className="font-semibold text-slate-100">{Math.round(entry.Calories ?? 0)}</span>{' '}
              kcal
            </>
          ) : (
            <>
              <span
                className={
                  action === 'deleted' ? 'text-slate-600 line-through' : 'font-semibold text-slate-100'
                }
              >
                {Math.round(entry.Calories ?? 0)}
              </span>{' '}
              kcal
            </>
          )}
        </span>
      </div>
      <div
        className={`mt-1 text-sm ${
          action === 'deleted' ? 'text-slate-500 line-through' : 'text-slate-100'
        }`}
      >
        {entry.Description}
      </div>
      <div className="mt-0.5 text-[11px] text-slate-500">
        P {Math.round(entry.Protein_g ?? 0)}g · C {Math.round(entry.Carbs_g ?? 0)}g · F{' '}
        {Math.round(entry.Fat_g ?? 0)}g
        {entry.AI_Confidence ? <> · {entry.AI_Confidence}</> : null}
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
