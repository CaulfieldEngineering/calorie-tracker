import { toBlob } from 'html-to-image'

/**
 * Diary image export (devnote #131).
 *
 * Captures a DOM node as a PNG blob with the full scrollable content
 * rendered — not clipped to the viewport. Joe's ask: "screenshot
 * should be the full diary content (not just what's clipped to the
 * viewport)".
 *
 * Approach: walk the node looking for the first descendant with
 * `overflow-y: auto`-ish (the DayView / RangeView scroll container),
 * temporarily set its overflow to `visible` and intrinsic height to
 * `scrollHeight` so html-to-image sees the unclipped tree, then
 * restore the original styles in a try/finally. The Export button
 * itself is decorated with `data-export-exclude` so it's filtered out
 * of its own screenshot.
 */

export interface ExportImageOptions {
  /** Optional date-range label prepended above the captured content. */
  rangeLabel?: string
}

/**
 * Capture an element as a PNG blob at 2x pixel ratio (Retina-crisp).
 * Mutates+restores the descendant scroll container so the full
 * scrollHeight is visible during capture.
 */
export async function captureDiaryAsPng(
  node: HTMLElement,
  options: ExportImageOptions = {},
): Promise<Blob> {
  const scrollContainer = findScrollContainer(node)
  let previous: { overflow: string; maxHeight: string; height: string } | null = null
  if (scrollContainer) {
    previous = {
      overflow: scrollContainer.style.overflow,
      maxHeight: scrollContainer.style.maxHeight,
      height: scrollContainer.style.height,
    }
    // Layout order matters: set height BEFORE relaxing overflow so the
    // descendant content already fits the intrinsic box at the moment
    // html-to-image walks it.
    scrollContainer.style.height = `${scrollContainer.scrollHeight}px`
    scrollContainer.style.maxHeight = 'none'
    scrollContainer.style.overflow = 'visible'
  }

  let label: HTMLElement | null = null
  if (options.rangeLabel) {
    label = document.createElement('div')
    label.textContent = options.rangeLabel
    // Inline styles only — html-to-image walks computed style for each
    // node, but new nodes inserted right before capture haven't been
    // through Tailwind. Inline matches the dark theme.
    label.style.cssText =
      'padding: 14px 18px; font-size: 14px; font-weight: 600; ' +
      'color: rgb(241, 245, 249); background: rgb(2, 6, 23); ' +
      "font-family: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; " +
      'border-bottom: 1px solid rgb(30, 41, 59); letter-spacing: 0.01em;'
    node.insertBefore(label, node.firstChild)
  }

  try {
    const blob = await toBlob(node, {
      backgroundColor: '#020617', // tailwind slate-950
      pixelRatio: 2,
      cacheBust: true,
      filter: (el) => {
        if (!(el instanceof HTMLElement)) return true
        return el.dataset?.exportExclude == null
      },
    })
    if (!blob) throw new Error('Image capture produced empty blob')
    return blob
  } finally {
    if (label && label.parentNode) label.parentNode.removeChild(label)
    if (scrollContainer && previous) {
      scrollContainer.style.overflow = previous.overflow
      scrollContainer.style.maxHeight = previous.maxHeight
      scrollContainer.style.height = previous.height
    }
  }
}

/**
 * The Diary content has exactly one inner scroll container (DayView's
 * meal-section list, or RangeView's day-summary list). Heuristic: the
 * first descendant whose computed `overflow-y` is `auto` or `scroll`.
 * Falling through to null is fine — the capture still works for
 * non-scrollable views, the image just shows whatever's currently
 * rendered.
 */
function findScrollContainer(root: HTMLElement): HTMLElement | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  let next = walker.nextNode()
  while (next) {
    if (next instanceof HTMLElement) {
      const oy = window.getComputedStyle(next).overflowY
      if (oy === 'auto' || oy === 'scroll') return next
    }
    next = walker.nextNode()
  }
  return null
}

/**
 * Try to write the PNG blob to the OS clipboard. Returns true on
 * success. iOS Safari support is partial — callers should fall back
 * to Web Share / download when this returns false.
 */
export async function copyBlobToClipboard(blob: Blob): Promise<boolean> {
  if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function') return false
  if (typeof ClipboardItem === 'undefined') return false
  try {
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
    return true
  } catch {
    return false
  }
}

/**
 * Trigger a download. Works everywhere. On iOS PWA the file lands in
 * Files; on macOS / Windows it lands in Downloads. The Web Share path
 * (next helper) is generally nicer on iOS — prefer that when caller
 * wants "save as photo" semantics.
 */
export function downloadBlobAsFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // Defer revoke — iOS Safari kicks the download asynchronously and
  // revoking too eagerly can race.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Open the OS share sheet with the blob as a file (Web Share API
 * Level 2). On iOS PWA this surfaces "Save to Photos" as one of the
 * options — the most native-feeling path. Returns true if the share
 * sheet was successfully shown.
 */
export async function shareBlobAsFile(blob: Blob, filename: string): Promise<boolean> {
  if (typeof navigator.share !== 'function') return false
  const file = new File([blob], filename, { type: blob.type })
  if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) {
    return false
  }
  try {
    await navigator.share({ files: [file] })
    return true
  } catch (err) {
    // The user dismissing the share sheet throws AbortError. Don't
    // treat that as a hard failure that should fall back to download
    // (they clearly chose to cancel).
    if (err instanceof DOMException && err.name === 'AbortError') return true
    return false
  }
}
