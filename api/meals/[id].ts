import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  deleteRecord,
  getAuthHeadersFromRequest,
  listRecords,
  tableIds,
  updateRecord,
  uploadDataUrl,
  type NocoAttachmentMeta,
} from '../_lib/supabase.js'
import { requireAccess } from '../_lib/access.js'

/**
 * GET    /api/meals/:id  — single meal row.
 * PATCH  /api/meals/:id  — update title/desc/macros/tags + optional new
 *                          photos (data URLs uploaded and APPENDED to
 *                          the existing Photos list).
 * DELETE /api/meals/:id  — remove the saved meal.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  const id = Number(req.query.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: 'invalid id' })
    return
  }

  try {
    const tableId = tableIds.meals()
    const auth = getAuthHeadersFromRequest(req)

    if (req.method === 'GET') {
      const result = await listRecords<Record<string, unknown>>(tableId, {
        where: `(Id,eq,${id})`,
        limit: 1,
      }, auth)
      const row = result.list[0]
      if (!row) {
        res.status(404).json({ error: 'not found' })
        return
      }
      res.status(200).json(row)
      return
    }

    if (req.method === 'PATCH') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const patch: Record<string, unknown> = {}
      const map: Record<string, string> = {
        title: 'Title',
        description: 'Description',
        calories: 'Calories',
        protein: 'Protein',
        carbs: 'Carbs',
        fat: 'Fat',
        tags: 'Tags',
      }
      for (const [k, v] of Object.entries(body)) {
        if (k in map && v !== undefined) patch[map[k]] = v
      }

      // Optional new photos: upload + APPEND to the existing array on the
      // row (NocoDB Attachment column expects the full list back, not a
      // delta).
      const rawNew = Array.isArray(body.photoDataUrls)
        ? (body.photoDataUrls as unknown[])
        : []
      const uploadFailures: string[] = []
      if (rawNew.length > 0) {
        const existing = await listRecords<Record<string, unknown>>(tableId, {
          where: `(Id,eq,${id})`,
          limit: 1,
        }, auth)
        const before = existing.list[0]
        let combined: NocoAttachmentMeta[] = []
        const beforePhotos = before?.Photos
        if (Array.isArray(beforePhotos)) combined = beforePhotos as NocoAttachmentMeta[]
        else if (typeof beforePhotos === 'string' && beforePhotos) {
          try {
            const parsed = JSON.parse(beforePhotos)
            if (Array.isArray(parsed)) combined = parsed as NocoAttachmentMeta[]
          } catch {
            // ignore
          }
        }
        for (const item of rawNew) {
          if (typeof item !== 'string' || !item.startsWith('data:')) continue
          try {
            const meta = await uploadDataUrl(item, 'meal-photos', auth)
            combined.push(meta)
          } catch (err) {
            uploadFailures.push(err instanceof Error ? err.message : String(err))
          }
        }
        patch.Photos = combined
      }

      const updated = await updateRecord(tableId, id, patch, auth)
      res.status(200).json({
        ...(updated as Record<string, unknown>),
        ...(uploadFailures.length ? { _uploadWarnings: uploadFailures } : {}),
      })
      return
    }

    if (req.method === 'DELETE') {
      await deleteRecord(tableId, id, auth)
      res.status(204).end()
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
}
