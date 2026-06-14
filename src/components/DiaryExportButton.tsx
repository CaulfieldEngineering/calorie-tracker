import { useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import {
  captureDiaryAsPng,
  downloadBlobAsFile,
  shareBlobAsFile,
} from '../lib/export-diary-image'

interface Props {
  /** Resolver for the DOM node to capture. Resolved fresh per click
   *  so the consumer can pick the right node when the view changes. */
  getCaptureNode: () => HTMLElement | null
  /** Label drawn above the captured content (e.g. "Diary — Jun 12, 2026"). */
  rangeLabel: string
  /** Filename slug used for download / share. ".png" appended automatically. */
  filenameSlug: string
  /** Disable the button when there's no data to export (loading, errored). */
  disabled?: boolean
}

/**
 * Single-tap Diary export (devnote #140).
 *
 * Tap → capture the Diary content as PNG → hand to the OS share sheet
 * (Web Share API Level 2). On iOS PWA / native the sheet includes
 * Save to Photos, Copy, AirDrop, Messages — every destination the
 * prior two-option popover offered plus the rest of the user's share
 * extensions. On browsers without Web Share Level 2, falls back to a
 * download.
 *
 * #140 dropped the "Copy as image" / "Save as image" popover because
 * both options ended up at the OS share sheet anyway. Removing the
 * intermediate dropdown is one fewer tap with no lost capability.
 *
 * The button itself is marked `data-export-exclude` so it's filtered
 * out of any image whose capture root happens to include it.
 */
export function DiaryExportButton({
  getCaptureNode,
  rangeLabel,
  filenameSlug,
  disabled,
}: Props) {
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  async function handleClick() {
    if (busy) return
    setBusy(true)
    let next: { kind: 'ok' | 'err'; text: string } | null = null
    try {
      const node = getCaptureNode()
      if (!node) throw new Error('Diary not ready')
      const blob = await captureDiaryAsPng(node, { rangeLabel })
      const shared = await shareBlobAsFile(blob, `${filenameSlug}.png`)
      if (!shared) {
        // No Web Share API — fall back to a synthetic <a download>
        // click. Toast confirms because there's no OS sheet to
        // serve as the confirmation cue.
        downloadBlobAsFile(blob, `${filenameSlug}.png`)
        next = { kind: 'ok', text: 'Image downloaded' }
      }
      // Web Share path: skip the toast. The iOS share sheet IS the
      // confirmation — a "Shared!" toast on top of the sheet looks
      // redundant, and shareBlobAsFile treats user-cancel (AbortError)
      // as success, so the toast would lie when they dismissed.
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'export failed'
      next = { kind: 'err', text: `Couldn't export — ${msg.slice(0, 80)}` }
    } finally {
      setBusy(false)
      if (next) {
        setToast(next)
        setTimeout(() => setToast(null), 2400)
      }
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={disabled || busy}
        aria-label="Export Diary as image"
        data-export-exclude=""
        className="flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-100 transition-colors hover:border-slate-600 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? (
          <Loader2 size={14} strokeWidth={1.75} className="animate-spin" />
        ) : (
          <Download size={14} strokeWidth={1.75} />
        )}
        Export
      </button>
      {toast && (
        <div
          // Fixed center-top so the page chrome doesn't reflow. Only
          // shown for the download-fallback success and the error path
          // (Web Share success skips the toast — the OS sheet is its
          // own confirmation).
          className={`pointer-events-none fixed left-1/2 top-20 z-50 -translate-x-1/2 rounded-md border px-3 py-1.5 text-xs shadow-xl ${
            toast.kind === 'ok'
              ? 'border-emerald-900/60 bg-emerald-950/40 text-emerald-200'
              : 'border-rose-900/60 bg-rose-950/40 text-rose-200'
          }`}
          role="status"
        >
          {toast.text}
        </div>
      )}
    </>
  )
}
