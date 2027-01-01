// 1024px long edge (token-cost-audit). Anthropic bills image tokens as
// ~(w*h)/750 BELOW its 1568px cap — so the old "loss-free at 1280"
// reasoning was wrong for billing: 1280x960 ≈ 1,575 tok vs 1024x768 ≈
// 1,008 tok, a ~25-35% per-image cut with no measurable loss of food /
// nutrition-label legibility at this range. Applied in fileToAttachment,
// which every chat / devnote / meal image attach path goes through, so
// the limit covers all four surfaces. (Don't drop below ~1024 without
// validating nutrition-label reading.)
const MAX_DIM = 1024
const JPEG_QUALITY = 0.8

/**
 * Hard cap on images per chat send (devnote #126).
 *
 * Multi-modal vision + the AI's subsequent tool calls consume real
 * processing budget per image. the user's #133 stream-cutoff with 7
 * photos blew past Vercel's 60s function ceiling; #134 added a
 * soft watchdog so the user gets a clean error, this is the
 * upstream fix — prevent the user from landing in that situation
 * at all. Tightened to 4 (was 5) so we keep more headroom for the
 * tool-call rounds that typically follow a multi-image turn.
 *
 * Mirrored on the server side in api/chat.ts (no cross-package
 * imports between src/ and api/). If you change the number here,
 * update BOTH spots.
 */
export const MAX_IMAGES_PER_SEND = 4

export interface ImageAttachment {
  id: string
  dataUrl: string
  width: number
  height: number
  bytes: number
}

export async function fileToAttachment(file: File): Promise<ImageAttachment> {
  if (!file.type.startsWith('image/')) {
    throw new Error(`unsupported file type: ${file.type}`)
  }

  const bitmap = await createImageBitmap(file)
  const { width, height } = fit(bitmap.width, bitmap.height, MAX_DIM)

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas 2d context unavailable')
  ctx.drawImage(bitmap, 0, 0, width, height)
  bitmap.close?.()

  const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY)
  return {
    id: Math.random().toString(36).slice(2, 10),
    dataUrl,
    width,
    height,
    bytes: Math.round((dataUrl.length * 3) / 4),
  }
}

function fit(w: number, h: number, max: number) {
  if (w <= max && h <= max) return { width: w, height: h }
  const ratio = w > h ? max / w : max / h
  return { width: Math.round(w * ratio), height: Math.round(h * ratio) }
}

export async function filesToAttachments(files: FileList | File[]): Promise<ImageAttachment[]> {
  const arr = Array.from(files).filter((f) => f.type.startsWith('image/'))
  return Promise.all(arr.map(fileToAttachment))
}
