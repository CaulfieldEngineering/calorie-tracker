import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Bug, Lightbulb, FileText, X } from 'lucide-react'
import { createDevNote } from '../lib/api'
import type { DevNoteSeverity, DevNoteType } from '../lib/types'

interface Props {
  onClose: () => void
}

const TYPES: { value: DevNoteType; label: string; Icon: typeof Bug }[] = [
  { value: 'bug', label: 'Bug', Icon: Bug },
  { value: 'feature', label: 'Feature', Icon: Lightbulb },
  { value: 'note', label: 'Note', Icon: FileText },
]

const SEVERITIES: DevNoteSeverity[] = ['low', 'medium', 'high']

export function DevNoteModal({ onClose }: Props) {
  const location = useLocation()
  const [type, setType] = useState<DevNoteType>('bug')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [severity, setSeverity] = useState<DevNoteSeverity>('medium')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!title.trim() || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      await createDevNote({
        title: title.trim(),
        description: description.trim() || undefined,
        type,
        severity,
        page: location.pathname,
        userAgent: navigator.userAgent,
        source: 'manual',
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="safe-bottom w-full max-w-lg rounded-t-2xl border border-slate-800 bg-slate-950 p-5 shadow-2xl sm:rounded-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold tracking-tight text-slate-100">New dev note</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-800 hover:text-slate-300"
          >
            <X size={14} strokeWidth={2} />
          </button>
        </div>

        <div className="mb-4 grid grid-cols-3 gap-2">
          {TYPES.map(({ value, label, Icon }) => (
            <button
              key={value}
              type="button"
              onClick={() => setType(value)}
              className={`flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors ${
                type === value
                  ? 'border-slate-600 bg-slate-800 text-slate-100'
                  : 'border-slate-800 bg-slate-950 text-slate-500 hover:border-slate-700 hover:text-slate-300'
              }`}
            >
              <Icon size={14} strokeWidth={1.75} />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <label className="mb-3 grid gap-1.5">
          <span className="text-[11px] uppercase tracking-wide text-slate-500">Title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Short summary"
            autoFocus
            className="rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
          />
        </label>

        <label className="mb-4 grid gap-1.5">
          <span className="text-[11px] uppercase tracking-wide text-slate-500">Details</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            placeholder="Steps, expected behavior, anything else"
            className="resize-none rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
          />
        </label>

        <div className="mb-4 grid gap-1.5">
          <span className="text-[11px] uppercase tracking-wide text-slate-500">
            {type === 'feature' ? 'Priority' : 'Severity'}
          </span>
          <div className="flex gap-1.5">
            {SEVERITIES.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSeverity(s)}
                className={`flex-1 rounded-md border px-3 py-1.5 text-xs capitalize transition-colors ${
                  severity === s
                    ? 'border-slate-600 bg-slate-800 text-slate-100'
                    : 'border-slate-800 bg-slate-950 text-slate-500 hover:border-slate-700'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="mb-3 rounded-md border border-rose-900/60 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="text-[11px] text-slate-600">
          Auto: {location.pathname} · {navigator.userAgent.slice(0, 50)}…
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 text-sm text-slate-400 hover:text-slate-200"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!title.trim() || submitting}
            className="rounded-md bg-slate-100 px-4 py-1.5 text-sm font-medium text-slate-900 hover:bg-white disabled:bg-slate-800 disabled:text-slate-500"
          >
            {submitting ? 'Saving' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  )
}
