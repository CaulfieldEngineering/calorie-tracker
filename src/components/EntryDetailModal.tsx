import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { FoodEntry, NocoAttachmentMeta } from '../lib/types'
import { deriveEntryTitle } from '../lib/types'
import { parseEntryDateTime } from '../lib/time'
import { useFocusTrap } from '../lib/useFocusTrap'
import { Markdown } from './Markdown'
import { ImageLightbox } from './ImageLightbox'

interface Props {
  entry: FoodEntry
  onClose: () => void
}

/**
 * Diary entry detail modal (devnote feature #35).
 *
 * Title prominent, Description rendered as markdown, Photos surfaced as a
 * thumbnail strip. Tapping a thumbnail opens the shared ImageLightbox over
 * the modal — z-index on the lightbox is higher so stacking works without
 * z-fighting. Close: X / tap-outside / Escape / swipe-down.
 */
export function EntryDetailModal({ entry, onClose }: Props) {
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

  // Trap Tab/Shift+Tab inside the modal so keyboard focus can't
  // escape to the page below (devnote #83 batch 3). Also restores
  // focus to the trigger element on close.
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

  const title = deriveEntryTitle(entry)
  const photos = parsePhotos(entry.Photos)
  const showDescription =
    entry.Description && entry.Description.trim() && entry.Description.trim() !== title.trim()

  return (
    // Centered floating modal (devnote #51) — was previously bottom-
    // docked with rounded-top corners. Same pattern as ImageLightbox:
    // (a) backdrop fills the full viewport with the dim + blur, (b) an
    // inset wrapper reserves safe-area padding and centers the panel,
    // (c) the panel itself has rounded corners on all four sides and a
    // max-w cap so it doesn't span the full inset on tablet/desktop.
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
          aria-labelledby="entry-modal-title"
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          style={{
            transform: `translateY(${translateY}px)`,
            transition: translateY === 0 ? 'transform 180ms ease-out' : 'none',
          }}
          // max-h-full caps the panel at the inset wrapper's height; the
          // inner scroll region below handles overflow when content is
          // taller than that.
          className="flex max-h-full w-full max-w-2xl flex-col rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl outline-none"
        >
        <header className="flex items-start justify-between gap-3 border-b border-slate-800/60 px-5 pb-3 pt-5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
              <span>{formatLocal(entry.DateTime)}</span>
              {entry.Meal && (
                <>
                  <span className="text-slate-700">·</span>
                  <span>{entry.Meal}</span>
                </>
              )}
              {entry.AI_Confidence && (
                <>
                  <span className="text-slate-700">·</span>
                  <span>{entry.AI_Confidence}</span>
                </>
              )}
            </div>
            <h2 id="entry-modal-title" className="mt-1 text-base font-semibold tracking-tight text-slate-100">
              {title}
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
          <Stat label="kcal" value={Math.round(entry.Calories ?? 0)} />
          <Stat label="P" suffix="g" value={Math.round(entry.Protein_g ?? 0)} />
          <Stat label="C" suffix="g" value={Math.round(entry.Carbs_g ?? 0)} />
          <Stat label="F" suffix="g" value={Math.round(entry.Fat_g ?? 0)} />
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {showDescription && (
            <div className="text-sm leading-relaxed text-slate-200">
              <Markdown text={entry.Description} />
            </div>
          )}
          {!showDescription && (
            <div className="text-xs text-slate-600">No additional notes.</div>
          )}

          {photos.length > 0 && (
            <section className="mt-5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Photos
              </h3>
              <ul className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                {photos.map((p, i) => (
                  <li key={i}>
                    <EntryPhoto
                      url={p.signedUrl ?? p.url}
                      title={p.title}
                      onOpen={setLightboxSrc}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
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

function formatLocal(iso: string): string {
  if (!iso) return ''
  const d = parseEntryDateTime(iso)
  if (isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/**
 * One diary-photo thumbnail with graceful degradation. A missing URL (cache
 * stripped its expiring signedUrl) or a load error (URL expired) renders a
 * "photo" placeholder instead of a broken-image icon; the broken flag resets
 * when a fresh URL arrives so the next healthy fetch displays it. Mirrors the
 * chat ChatImage behaviour (photo-regression fix — the diary modal had no
 * fallback at all).
 */
function EntryPhoto({
  url,
  title,
  onOpen,
}: {
  url: string | undefined
  title?: string
  onOpen: (src: string) => void
}) {
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    setBroken(false)
  }, [url])

  if (!url || broken) {
    return (
      <div
        className="flex aspect-square w-full items-center justify-center rounded-md border border-slate-700 bg-slate-800/40 text-[10px] uppercase tracking-wide text-slate-500"
        aria-label={broken ? 'Image unavailable' : 'Photo placeholder'}
      >
        {broken ? 'unavailable' : 'photo'}
      </div>
    )
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(url)}
      aria-label={`Open ${title ?? 'photo'}`}
      className="block aspect-square w-full overflow-hidden rounded-md ring-1 ring-slate-700 transition-opacity hover:opacity-90"
    >
      <img
        src={url}
        alt={title ?? ''}
        loading="lazy"
        onError={() => setBroken(true)}
        className="h-full w-full object-cover"
      />
    </button>
  )
}

function parsePhotos(raw: FoodEntry['Photos']): NocoAttachmentMeta[] {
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
