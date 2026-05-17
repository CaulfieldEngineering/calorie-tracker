import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Bug, Lightbulb, FileText, X } from 'lucide-react'
import { createDevNote } from '../lib/api'
import { fileToAttachment, filesToAttachments, type ImageAttachment } from '../lib/images'
import { AttachButton } from './AttachButton'
import { useFocusTrap } from '../lib/useFocusTrap'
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
  const [staged, setStaged] = useState<ImageAttachment[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLFormElement>(null)

  // a11y: Escape closes the dialog. We capture so it works even if a child
  // input has focus and would otherwise consume the keydown.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose, submitting])

  // Trap Tab inside the dialog (devnote #83 batch 3); initial focus
  // lands on the title input so the user can start typing
  // immediately.
  useFocusTrap(
    dialogRef as React.RefObject<HTMLElement | null>,
    true,
    titleInputRef as React.RefObject<HTMLElement | null>,
  )

  async function addFiles(files: FileList | File[]) {
    setError(null)
    try {
      const next = await filesToAttachments(files)
      if (next.length) setStaged((s) => [...s, ...next])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function onPaste(e: React.ClipboardEvent) {
    const items = Array.from(e.clipboardData.items)
    const files = items
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f)
    if (!files.length) return
    e.preventDefault()
    setError(null)
    try {
      const atts = await Promise.all(files.map(fileToAttachment))
      setStaged((s) => [...s, ...atts])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  function removeStaged(id: string) {
    setStaged((s) => s.filter((a) => a.id !== id))
  }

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
        attachmentDataUrls: staged.length ? staged.map((a) => a.dataUrl) : undefined,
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
      role="presentation"
    >
      <form
        ref={dialogRef}
        onSubmit={submit}
        onPaste={onPaste}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="devnote-modal-title"
        className="safe-bottom w-full max-w-lg rounded-t-2xl border border-slate-800 bg-slate-950 p-5 shadow-2xl sm:rounded-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 id="devnote-modal-title" className="text-sm font-semibold tracking-tight text-slate-100">
            New dev note
          </h2>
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
            ref={titleInputRef}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Short summary"
            required
            maxLength={200}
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
          <span className="text-[11px] uppercase tracking-wide text-slate-500">Attachments</span>
          <div className="flex flex-wrap items-center gap-2">
            <AttachButton onFiles={(f) => void addFiles(f)} />
            {staged.map((a) => (
              <div key={a.id} className="relative">
                <img src={a.dataUrl} alt="" className="h-14 w-14 rounded-md object-cover" />
                <button
                  type="button"
                  onClick={() => removeStaged(a.id)}
                  aria-label="Remove attachment"
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-xs text-slate-200 ring-1 ring-slate-700"
                >
                  ×
                </button>
              </div>
            ))}
            {staged.length === 0 && (
              <span className="text-[11px] text-slate-600">
                Tap + or paste a screenshot. Optional.
              </span>
            )}
          </div>
        </div>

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
