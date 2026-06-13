import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { copyBlobToClipboard, downloadBlobAsFile, shareBlobAsFile } from './export-diary-image'

/**
 * Unit coverage for the Diary export side-effect helpers (#131).
 * The capture-DOM path (captureDiaryAsPng) exercises layout + html-to-image
 * canvas rendering which doesn't run cleanly under happy-dom; that path is
 * verified manually in-browser. These tests lock in the dispatch logic so a
 * future refactor doesn't accidentally break the iOS-Safari fallback chain.
 */

describe('copyBlobToClipboard', () => {
  beforeEach(() => {
    // Reset clipboard between tests.
    vi.unstubAllGlobals()
  })

  it('returns false when navigator.clipboard.write is missing', async () => {
    vi.stubGlobal('navigator', { clipboard: {} })
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await copyBlobToClipboard(blob)).toBe(false)
  })

  it('returns false when ClipboardItem is missing (iOS Safari pre-13.4)', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { write } })
    vi.stubGlobal('ClipboardItem', undefined)
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await copyBlobToClipboard(blob)).toBe(false)
    expect(write).not.toHaveBeenCalled()
  })

  it('returns true after a successful write', async () => {
    const write = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { write } })
    vi.stubGlobal('ClipboardItem', class FakeClipboardItem {})
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await copyBlobToClipboard(blob)).toBe(true)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('returns false when write rejects (permissions, focus, etc.)', async () => {
    const write = vi.fn().mockRejectedValue(new Error('NotAllowedError'))
    vi.stubGlobal('navigator', { clipboard: { write } })
    vi.stubGlobal('ClipboardItem', class FakeClipboardItem {})
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await copyBlobToClipboard(blob)).toBe(false)
  })
})

describe('shareBlobAsFile', () => {
  let originalUrl: typeof URL
  beforeEach(() => {
    vi.unstubAllGlobals()
    originalUrl = globalThis.URL
  })
  afterEach(() => {
    globalThis.URL = originalUrl
  })

  it('returns false when navigator.share is missing', async () => {
    vi.stubGlobal('navigator', {})
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await shareBlobAsFile(blob, 'diary.png')).toBe(false)
  })

  it('returns false when canShare reports the file payload as unsupported', async () => {
    const share = vi.fn()
    const canShare = vi.fn().mockReturnValue(false)
    vi.stubGlobal('navigator', { share, canShare })
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await shareBlobAsFile(blob, 'diary.png')).toBe(false)
    expect(share).not.toHaveBeenCalled()
  })

  it('returns true on a successful share', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    const canShare = vi.fn().mockReturnValue(true)
    vi.stubGlobal('navigator', { share, canShare })
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await shareBlobAsFile(blob, 'diary.png')).toBe(true)
    expect(share).toHaveBeenCalledTimes(1)
    const arg = share.mock.calls[0][0] as { files: File[] }
    expect(arg.files[0]).toBeInstanceOf(File)
    expect(arg.files[0].name).toBe('diary.png')
  })

  it('treats user-cancel (AbortError) as a "shown then dismissed" success', async () => {
    // The user opened the share sheet but tapped Cancel. The Web Share
    // spec throws AbortError for that. We treat it as success because
    // the alternative (silently falling through to a download) is
    // worse — the user explicitly chose not to save.
    const share = vi.fn().mockRejectedValue(new DOMException('cancel', 'AbortError'))
    const canShare = vi.fn().mockReturnValue(true)
    vi.stubGlobal('navigator', { share, canShare })
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await shareBlobAsFile(blob, 'diary.png')).toBe(true)
  })

  it('returns false on other share errors', async () => {
    const share = vi.fn().mockRejectedValue(new Error('Permission denied'))
    const canShare = vi.fn().mockReturnValue(true)
    vi.stubGlobal('navigator', { share, canShare })
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await shareBlobAsFile(blob, 'diary.png')).toBe(false)
  })
})

describe('downloadBlobAsFile', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('inserts and clicks an anchor with the requested filename', () => {
    const createObjectURL = vi.fn().mockReturnValue('blob:fake-url')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    const click = vi.fn()
    const appendChild = vi.spyOn(document.body, 'appendChild')
    const removeChild = vi.spyOn(document.body, 'removeChild')
    const originalCreateElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      const el = originalCreateElement(tag)
      if (tag === 'a') (el as HTMLAnchorElement).click = click
      return el
    })

    const blob = new Blob(['x'], { type: 'image/png' })
    downloadBlobAsFile(blob, 'diary-2026-06-12.png')

    expect(createObjectURL).toHaveBeenCalledWith(blob)
    expect(appendChild).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledTimes(1)
    expect(removeChild).toHaveBeenCalledTimes(1)
    const appendedEl = appendChild.mock.calls[0][0] as HTMLAnchorElement
    expect(appendedEl.tagName).toBe('A')
    expect(appendedEl.download).toBe('diary-2026-06-12.png')
    expect(appendedEl.href).toBe('blob:fake-url')
  })
})
