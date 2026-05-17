import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { createMeal, updateMeal, type MealCreateInput } from '../lib/api'
import type { Meal } from '../lib/types'
import { fileToAttachment, filesToAttachments, type ImageAttachment } from '../lib/images'
import { AttachButton } from './AttachButton'
import { useFocusTrap } from '../lib/useFocusTrap'

interface Props {
  /** When provided, the modal is in EDIT mode and pre-fills from this meal. */
  meal?: Meal
  onClose: () => void
  /** Called with the created/updated meal so the list page can refresh. */
  onSaved: (m: Meal) => void
}

/**
 * Create-or-edit a saved meal (devnote #55). Same modal frame as
 * EntryDetailModal / DevNotesModal — centered, inset-aware, escape-able.
 *
 * Title + Description + macros are required-ish; we don't block submit
 * on missing macros (the user might fill them in later, or the AI saved
 * a stub). Photos are optional and APPENDED to the existing list on
 * edit.
 */
export function MealFormModal({ meal, onClose, onSaved }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const isEdit = meal != null

  const [title, setTitle] = useState(meal?.Title ?? '')
  const [description, setDescription] = useState(meal?.Description ?? '')
  const [calories, setCalories] = useState<string>(String(meal?.Calories ?? ''))
  const [protein, setProtein] = useState<string>(String(meal?.Protein ?? ''))
  const [carbs, setCarbs] = useState<string>(String(meal?.Carbs ?? ''))
  const [fat, setFat] = useState<string>(String(meal?.Fat ?? ''))
  const [tags, setTags] = useState(meal?.Tags ?? '')
  const [staged, setStaged] = useState<ImageAttachment[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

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

  // Trap Tab inside the modal (devnote #83 batch 3). Initial focus
  // goes to the title input rather than the first-in-DOM Close X
  // button so opening lands on "ready to type".
  useFocusTrap(
    dialogRef as React.RefObject<HTMLElement | null>,
    true,
    titleRef as React.RefObject<HTMLElement | null>,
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
    const payload: MealCreateInput = {
      title: title.trim(),
      description: description.trim() || undefined,
      calories: parseNumber(calories),
      protein: parseNumber(protein),
      carbs: parseNumber(carbs),
      fat: parseNumber(fat),
      tags: tags.trim() || undefined,
      photoDataUrls: staged.length ? staged.map((a) => a.dataUrl) : undefined,
    }
    try {
      const saved = isEdit && meal?.Id
        ? await updateMeal(meal.Id, payload)
        : await createMeal(payload)
      onSaved(saved)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSubmitting(false)
    }
  }

  return (
    <div
      role="presentation"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
    >
      <div
        className="absolute flex items-center justify-center"
        style={{
          inset:
            'max(env(safe-area-inset-top), 5vh) 5vw max(env(safe-area-inset-bottom), 5vh) 5vw',
        }}
      >
        <form
          ref={dialogRef as unknown as React.RefObject<HTMLFormElement>}
          role="dialog"
          aria-modal="true"
          aria-labelledby="meal-form-title"
          onSubmit={submit}
          onPaste={onPaste}
          onClick={(e) => e.stopPropagation()}
          className="flex max-h-full w-full max-w-lg flex-col rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl outline-none"
        >
          <header className="flex items-center justify-between border-b border-slate-800/60 px-5 py-3">
            <h2 id="meal-form-title" className="text-sm font-semibold tracking-tight text-slate-100">
              {isEdit ? 'Edit Meal' : 'New Meal'}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-800 hover:text-slate-300"
            >
              <X size={14} strokeWidth={2} />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            <label className="mb-3 grid gap-1.5">
              <span className="text-[11px] uppercase tracking-wide text-slate-500">Title</span>
              <input
                ref={titleRef}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Garden Salad"
                required
                maxLength={100}
                className="w-full rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
              />
            </label>

            <label className="mb-3 grid gap-1.5">
              <span className="text-[11px] uppercase tracking-wide text-slate-500">Description</span>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                placeholder="**Garden salad** with iceberg lettuce, tomato, **~3 tbsp** blue-cheese dressing."
                className="w-full resize-none rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
              />
            </label>

            <div className="mb-3 grid grid-cols-4 gap-2">
              <NumField label="kcal" value={calories} onChange={setCalories} />
              <NumField label="P (g)" value={protein} onChange={setProtein} />
              <NumField label="C (g)" value={carbs} onChange={setCarbs} />
              <NumField label="F (g)" value={fat} onChange={setFat} />
            </div>

            <label className="mb-3 grid gap-1.5">
              <span className="text-[11px] uppercase tracking-wide text-slate-500">
                Tags <span className="text-slate-600">(comma-separated, optional)</span>
              </span>
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="salad, lunch"
                className="w-full rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
              />
            </label>

            <div className="mb-3 grid gap-1.5">
              <span className="text-[11px] uppercase tracking-wide text-slate-500">Photos</span>
              <div className="flex flex-wrap items-center gap-2">
                <AttachButton onFiles={(f) => void addFiles(f)} />
                {staged.map((a) => (
                  <div key={a.id} className="relative">
                    <img src={a.dataUrl} alt="" className="h-14 w-14 rounded-md object-cover" />
                    <button
                      type="button"
                      onClick={() => removeStaged(a.id)}
                      aria-label="Remove photo"
                      className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-xs text-slate-200 ring-1 ring-slate-700"
                    >
                      ×
                    </button>
                  </div>
                ))}
                {staged.length === 0 && (
                  <span className="text-[11px] text-slate-600">
                    Tap + or paste a photo. Optional.
                  </span>
                )}
              </div>
            </div>

            {error && (
              <div role="alert" className="mb-3 rounded-md border border-rose-900/60 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}
          </div>

          <footer className="flex justify-end gap-2 border-t border-slate-800/60 px-5 py-3">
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
              {submitting ? 'Saving' : isEdit ? 'Save Changes' : 'Create Meal'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  )
}

function NumField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (v: string) => void
}) {
  return (
    <label className="grid min-w-0 gap-1">
      <span className="text-[10px] uppercase tracking-wide text-slate-500">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full min-w-0 rounded-md border border-slate-800 bg-slate-950 px-2 py-1.5 text-sm tabular-nums text-slate-100 focus:border-slate-600 focus:outline-none"
      />
    </label>
  )
}

function parseNumber(s: string): number {
  const n = Number(s)
  return Number.isFinite(n) ? n : 0
}
