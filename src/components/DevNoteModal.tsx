import { useState } from 'react'
import { useLocation } from 'react-router-dom'
import { createDevNote } from '../lib/api'
import type { DevNoteSeverity, DevNoteType } from '../lib/types'

interface Props {
  onClose: () => void
}

const TYPES: { value: DevNoteType; label: string; icon: string }[] = [
  { value: 'bug', label: 'Bug', icon: '🐛' },
  { value: 'feature', label: 'Feature', icon: '💡' },
  { value: 'note', label: 'Note', icon: '📝' },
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
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
      onClick={onClose}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="safe-bottom w-full max-w-lg rounded-t-2xl border border-slate-800 bg-slate-900 p-4 shadow-xl sm:rounded-2xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">New dev note</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-7 w-7 items-center justify-center rounded-full text-slate-400 hover:bg-slate-800"
          >
            ×
          </button>
        </div>

        <div className="mb-3 grid grid-cols-3 gap-2">
          {TYPES.map((t) => (
            <button
              key={t.value}
              type="button"
              onClick={() => setType(t.value)}
              className={`flex items-center justify-center gap-1 rounded-lg border px-2 py-2 text-sm ${
                type === t.value
                  ? 'border-sky-500 bg-sky-950 text-sky-300'
                  : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <span>{t.icon}</span> {t.label}
            </button>
          ))}
        </div>

        <label className="mb-3 grid gap-1">
          <span className="text-xs text-slate-400">Title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Short summary"
            autoFocus
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
          />
        </label>

        <label className="mb-3 grid gap-1">
          <span className="text-xs text-slate-400">Details (optional)</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            placeholder="Steps to reproduce, what you expected, or anything else"
            className="resize-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
          />
        </label>

        <div className="mb-3 grid gap-1">
          <span className="text-xs text-slate-400">
            {type === 'feature' ? 'Priority' : 'Severity'}
          </span>
          <div className="flex gap-1.5">
            {SEVERITIES.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSeverity(s)}
                className={`flex-1 rounded-full px-3 py-1 text-xs capitalize ${
                  severity === s ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="mb-3 rounded-lg bg-red-950 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        <div className="text-[11px] text-slate-500">
          Auto-attached: page={location.pathname}, user agent
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm text-slate-400 hover:text-slate-200"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!title.trim() || submitting}
            className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
          >
            {submitting ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  )
}
