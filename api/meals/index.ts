import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  createRecord,
  escapeLikeValue,
  getAuthHeadersFromRequest,
  listAllRecords,
  tableIds,
  uploadDataUrl,
  type NocoAttachmentMeta,
} from '../_lib/supabase.js'
import { requireAccess } from '../_lib/access.js'

/** 30s budget for retry-laden NocoDB reads (#103 follow-up). */
export const config = { maxDuration: 30 }

/**
 * GET  /api/meals?query=<text>&sort=recent|usage
 *   Returns list of saved meals. Optional `query` does a NocoDB
 *   `like` filter against Title or Description for the in-app search
 *   field. `sort=usage` orders by UsageCount descending (so a Most-
 *   Logged toggle in the UI just flips the sort).
 *
 * POST /api/meals
 *   Body: { title, description, calories, protein, carbs, fat,
 *           tags?, photoDataUrls? }
 *   Photo data URLs are uploaded through the existing NocoDB storage
 *   helper (same path uploadDataUrl already serves for chat / devnotes
 *   /food-entry attachments) so the new feature reuses one pipeline.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  try {
    const tableId = tableIds.meals()
    const auth = getAuthHeadersFromRequest(req)

    if (req.method === 'GET') {
      // escapeLikeValue (#146) — the raw query string is interpolated into
      // the NocoDB-grammar filter below; unescaped ( ) , ~ would let a
      // crafted search inject extra where clauses.
      const q = typeof req.query.query === 'string'
        ? escapeLikeValue(req.query.query.trim())
        : ''
      const sort = req.query.sort === 'usage' ? '-UsageCount,-CreatedAt' : '-CreatedAt'
      const where = q
        ? `(Title,like,%${q}%)~or(Description,like,%${q}%)~or(Tags,like,%${q}%)`
        : undefined
      // Paginate (devnote #90) — Meals can grow past PostgREST's 1000-row
      // single-page cap eventually. listAllRecords loops; the limit param
      // above was effectively 100 in practice and a power user could lose
      // saved meals from the picker.
      const result = await listAllRecords(tableId, { where, sort }, auth)
      res.status(200).json({ list: result.list, pageInfo: result.pageInfo })
      return
    }

    if (req.method === 'POST') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const photos: NocoAttachmentMeta[] = []
      const uploadFailures: string[] = []
      const rawPhotos = Array.isArray(body.photoDataUrls)
        ? (body.photoDataUrls as unknown[])
        : []
      for (const item of rawPhotos) {
        if (typeof item !== 'string' || !item.startsWith('data:')) continue
        try {
          const meta = await uploadDataUrl(item, 'meal-photos', auth)
          photos.push(meta)
        } catch (err) {
          uploadFailures.push(err instanceof Error ? err.message : String(err))
        }
      }

      const fields: Record<string, unknown> = {
        Title: String(body.title ?? '').trim() || 'Untitled',
        Description: body.description ?? '',
        Calories: numberOrZero(body.calories),
        Protein: numberOrZero(body.protein),
        Carbs: numberOrZero(body.carbs),
        Fat: numberOrZero(body.fat),
        Tags: typeof body.tags === 'string' ? body.tags : '',
        UsageCount: 0,
      }
      if (photos.length) fields.Photos = photos

      const created = await createRecord<Record<string, unknown>>(tableId, fields, auth)
      res.status(201).json({
        ...created,
        ...(uploadFailures.length ? { _uploadWarnings: uploadFailures } : {}),
      })
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
}

function numberOrZero(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}
