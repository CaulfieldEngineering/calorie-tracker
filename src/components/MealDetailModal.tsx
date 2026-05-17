import { useEffect, useRef, useState } from 'react'
import { Pencil, Trash2, X } from 'lucide-react'
import type { Meal, NocoAttachmentMeta } from '../lib/types'
import { useFocusTrap } from '../lib/useFocusTrap'
import { Markdown } from './Markdown'
import { ImageLightbox } from './ImageLightbox'

interface Props {
  meal: Meal
  onClose: () => void
  onEdit: (m: Meal) => void
  onDelete: (m: Meal) => void
  /** "Log this meal" CTA — opens a chat with a draft message pre-set
   *  via the chat-side draft store, OR fires the AI directly via the
   *  chat endpoint. For v1 we route to /chat with a draft so the user
   *  can review the language / add a modifier before sending. */
  onLog: (m: Meal) => void
}

/**
 * Read-only saved-meal detail (devnote #55) with Edit / Delete / Log
 * actions. Same modal frame as EntryDetailModal — centered, inset-
 * aware, escape-able, swipe-down-dismissable.
 */
export function MealDetailModal({ meal, onClose, onEdit, onDelete, onLog }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const touchStartY = useRef<number | null>(null)
  const [translateY, setTranslateY] = useState(0)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !lightboxSrc) {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose, lightboxSrc])

  // Trap Tab inside the modal (devnote #83 batch 3).
  useFocusTrap(dialogRef, true)

  function onTouchStart(e: React.TouchEvent) {
    touchStartY.current = e.touches[0].clientY
  }
  function onTouchMove(e: React.TouchEvent) {
    if (touchStartY.current == null) return
    const dy = e.touches[0].clientY - touchStartY.current
    if (dy > 0) setTranslateY(dy)
  }
  function onTouchEnd() {
    if (translateY > 120) onClose()
    else setTranslateY(0)
    touchStartY.current = null
  }

  const photos = parsePhotos(meal.Photos)
  const hasDescription = !!meal.Description && meal.Description.trim().length > 0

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
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="meal-detail-title"
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          style={{
            transform: `translateY(${translateY}px)`,
            transition: translateY === 0 ? 'transform 180ms ease-out' : 'none',
          }}
          className="flex max-h-full w-full max-w-2xl flex-col rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl outline-none"
        >
          <header className="flex items-start justify-between gap-3 border-b border-slate-800/60 px-5 pb-3 pt-5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
                {meal.Tags && <span>{meal.Tags}</span>}
                {typeof meal.UsageCount === 'number' && meal.UsageCount > 0 && (
                  <>
                    {meal.Tags && <span className="text-slate-700">·</span>}
                    <span>used {meal.UsageCount}×</span>
                  </>
                )}
              </div>
              <h2 id="meal-detail-title" className="mt-1 text-base font-semibold tracking-tight text-slate-100">
                {meal.Title}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-800 hover:text-slate-300"
            >
              <X size={14} strokeWidth={2} />
            </button>
          </header>

          <div className="grid grid-cols-4 gap-2 border-b border-slate-800/60 px-5 py-3 text-center text-[11px]">
            <Stat label="kcal" value={Math.round(meal.Calories ?? 0)} />
            <Stat label="P" suffix="g" value={Math.round(meal.Protein ?? 0)} />
            <Stat label="C" suffix="g" value={Math.round(meal.Carbs ?? 0)} />
            <Stat label="F" suffix="g" value={Math.round(meal.Fat ?? 0)} />
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {hasDescription ? (
              <div className="text-sm leading-relaxed text-slate-200">
                <Markdown text={meal.Description!} />
              </div>
            ) : (
              <div className="text-xs text-slate-600">No description.</div>
            )}

            {photos.length > 0 && (
              <section className="mt-5">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Photos</h3>
                <ul className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {photos.map((p, i) => {
                    const url = p.signedUrl ?? p.url
                    if (!url) return null
                    return (
                      <li key={i}>
                        <button
                          type="button"
                          onClick={() => setLightboxSrc(url)}
                          aria-label={`Open ${p.title ?? 'photo'}`}
                          className="block aspect-square w-full overflow-hidden rounded-md ring-1 ring-slate-700 transition-opacity hover:opacity-90"
                        >
                          <img src={url} alt={p.title ?? ''} loading="lazy" className="h-full w-full object-cover" />
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/60 px-5 py-3">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onEdit(meal)}
                className="flex items-center gap-1.5 rounded-md border border-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-slate-100"
              >
                <Pencil size={12} strokeWidth={1.75} />
                Edit
              </button>
              <button
                type="button"
                onClick={() => onDelete(meal)}
                className="flex items-center gap-1.5 rounded-md border border-rose-950/60 px-2.5 py-1.5 text-xs text-rose-400 hover:border-rose-900/80 hover:bg-rose-950/30"
              >
                <Trash2 size={12} strokeWidth={1.75} />
                Delete
              </button>
            </div>
            <button
              type="button"
              onClick={() => onLog(meal)}
              className="rounded-md bg-slate-100 px-4 py-1.5 text-sm font-medium text-slate-900 hover:bg-white"
            >
              Log This Meal
            </button>
          </footer>
        </div>
      </div>

      {lightboxSrc && (
        <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
      )}
    </div>
  )
}

function Stat({ label, value, suffix }: { label: string; value: number; suffix?: string }) {
  return (
    <div>
      <div className="font-mono text-base font-semibold tabular-nums text-slate-100">
        {value}
        {suffix ? <span className="text-slate-500">{suffix}</span> : null}
      </div>
      <div className="text-[10px] uppercase tracking-wide text-slate-600">{label}</div>
    </div>
  )
}

function parsePhotos(raw: Meal['Photos']): NocoAttachmentMeta[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw as NocoAttachmentMeta[]
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as NocoAttachmentMeta[]) : []
    } catch {
      return []
    }
  }
  return []
}
