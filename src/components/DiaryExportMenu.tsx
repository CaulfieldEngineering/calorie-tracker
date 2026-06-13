import { useEffect, useRef, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import {
  captureDiaryAsPng,
  copyBlobToClipboard,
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
 * Export Diary as image (devnote #131).
 *
 * Renders a small Export button in the Diary page header. Tap opens a
 * popover with "Copy as image" / "Save as image".
 *  - Copy: tries Clipboard API first, falls through to Web Share, then
 *    download if both fail.
 *  - Save: prefers Web Share (iOS PWA "Save to Photos"), falls back to
 *    a regular download.
 *
 * The button itself is marked `data-export-exclude` so it's filtered
 * out of any image whose capture root happens to include it.
 */
export function DiaryExportMenu({
  getCaptureNode,
  rangeLabel,
  filenameSlug,
  disabled,
}: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  // Click-outside to close the popover.
  useEffect(() => {
    if (!open) return
    function onDocClick(e: MouseEvent) {
      const target = e.target as Node | null
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [open])

  async function withBusy(okText: string, fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setOpen(false)
    try {
      await fn()
      setToast({ kind: 'ok', text: okText })
      setTimeout(() => setToast(null), 1500)
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'export failed'
      setToast({ kind: 'err', text: `Couldn't export — ${msg.slice(0, 80)}` })
      setTimeout(() => setToast(null), 2400)
    } finally {
      setBusy(false)
    }
  }

  async function handleCopy() {
    await withBusy('Copied to clipboard', async () => {
      const node = getCaptureNode()
      if (!node) throw new Error('Diary not ready')
      const blob = await captureDiaryAsPng(node, { rangeLabel })
      const ok = await copyBlobToClipboard(blob)
      if (ok) return
      // Clipboard refused (iOS Safari often does). Fall through to a
      // share/download so the user still gets the file.
      const shared = await shareBlobAsFile(blob, `${filenameSlug}.png`)
      if (!shared) downloadBlobAsFile(blob, `${filenameSlug}.png`)
    })
  }

  async function handleSave() {
    await withBusy('Saved image', async () => {
      const node = getCaptureNode()
      if (!node) throw new Error('Diary not ready')
      const blob = await captureDiaryAsPng(node, { rangeLabel })
      // Web Share API is the cleanest iOS PWA path — surfaces "Save
      // to Photos" alongside the regular share targets. Falls back to
      // a synthetic <a download> click on browsers without it.
      const shared = await shareBlobAsFile(blob, `${filenameSlug}.png`)
      if (!shared) downloadBlobAsFile(blob, `${filenameSlug}.png`)
    })
  }

  return (
    <div className="relative" ref={rootRef} data-export-exclude="">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled || busy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Export Diary as image"
        // #131c — was icon-only below the sm breakpoint, which meant a
        // ~32px Download icon was the only affordance on iPhone. Joe
        // didn't see it. Always show the "Export" label now; the
        // background is solid (not /60 transparent) and the border is
        // a touch lighter so it reads as a primary action rather than
        // a hint.
        className="flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-100 transition-colors hover:border-slate-600 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? (
          <Loader2 size={14} strokeWidth={1.75} className="animate-spin" />
        ) : (
          <Download size={14} strokeWidth={1.75} />
        )}
        Export
      </button>

      {open && !busy && (
        <div
          role="menu"
          className="absolute right-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-md border border-slate-800 bg-slate-950 p-1 shadow-xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleCopy()}
            className="block w-full rounded px-2 py-2 text-left text-xs text-slate-200 hover:bg-slate-900"
          >
            Copy as image
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleSave()}
            className="block w-full rounded px-2 py-2 text-left text-xs text-slate-200 hover:bg-slate-900"
          >
            Save as image
          </button>
        </div>
      )}

      {toast && (
        <div
          // Toast lives outside the popover so it survives the button
          // disabling and is positioned center-top of the viewport.
          // Fixed so the page chrome doesn't reflow.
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
    </div>
  )
}
