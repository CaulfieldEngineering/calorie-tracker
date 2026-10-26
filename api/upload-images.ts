import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getAuthHeadersFromRequest, uploadDataUrl } from './_lib/supabase.js'
import { requireAccess } from './_lib/access.js'

/**
 * POST /api/upload-images
 *
 * Upload a SINGLE base64 data URL to NocoDB storage and return the
 * resulting attachment metadata (devnote #67). The chat compose flow
 * calls this once per staged image BEFORE it calls /api/chat, so the
 * eventual chat-call payload contains only hosted URLs and stays well
 * under Vercel's ~4.5 MB serverless function body limit regardless of
 * how many images the user attached.
 *
 * Why one image per request: a body containing N data URLs is exactly
 * the 413 problem we're trying to avoid. The endpoint deliberately
 * accepts a single image so each individual call is small (~250 KB
 * post-compression). The client iterates sequentially.
 *
 * Why a dedicated endpoint and not, say, reusing /api/devnotes — that
 * endpoint creates a row; this one does NOT. It only uploads to
 * storage and returns the meta. The caller decides where the meta
 * eventually lands (a chat-history row, a devnote row, etc.).
 *
 * Storage path defaults to `chat-attachments` to match the existing
 * uploadDataUrl default. Future surfaces (meal photos, devnote
 * attachments) can pass their own path.
 */

interface UploadBody {
  /** A `data:image/...;base64,...` URL. */
  image: string
  /** Optional storage subdirectory; defaults to chat-attachments. */
  path?: string
}

/**
 * Storage prefixes this endpoint will write to (#150). These are the
 * three subdirectories the rest of the codebase uses with uploadDataUrl
 * (api/chat.ts, api/devnotes/index.ts, api/meals/*). Anything else in
 * the `path` body param — arbitrary nesting, traversal attempts, novel
 * prefixes — is rejected with a 400 rather than silently creating new
 * top-level storage directories.
 */
const ALLOWED_PATHS = new Set(['chat-attachments', 'devnote-attachments', 'meal-photos'])

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  const body = req.body as UploadBody | undefined
  if (!body || typeof body.image !== 'string' || !body.image.startsWith('data:')) {
    res.status(400).json({ error: 'image (data URL) required' })
    return
  }
  // Defence-in-depth: reject obviously oversized bodies BEFORE NocoDB
  // sees them. Vercel will already 413 anything bigger than ~4.5 MB,
  // so this is mostly to give a clearer error than a platform-level
  // bounce. The compression in src/lib/images.ts should keep every
  // image well under this; if a client somehow sends a raw camera
  // capture we want a useful error rather than a silent rejection.
  if (body.image.length > 6_000_000) {
    res.status(413).json({
      error: 'image too large after compression — please retry or reduce size',
    })
    return
  }

  // Whitelist the storage prefix (#150) — see ALLOWED_PATHS above.
  const path = typeof body.path === 'string' && body.path.trim()
    ? body.path.trim()
    : 'chat-attachments'
  if (!ALLOWED_PATHS.has(path)) {
    res.status(400).json({
      error: `invalid path — must be one of: ${[...ALLOWED_PATHS].join(', ')}`,
    })
    return
  }

  try {
    const auth = getAuthHeadersFromRequest(req)
    const meta = await uploadDataUrl(body.image, path, auth)
    res.status(200).json({ attachment: meta })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
