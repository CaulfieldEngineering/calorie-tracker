import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  createRecord,
  getAuthHeadersFromRequest,
  listAllRecords,
  tableIds,
  uploadDataUrl,
  type NocoAttachmentMeta,
} from '../_lib/supabase.js'
import { requireAccess } from '../_lib/access.js'

/** 30s budget for retry-laden NocoDB reads (#103 follow-up). */
export const config = { maxDuration: 30 }

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  try {
    const tableId = tableIds.devNotes()
    const auth = getAuthHeadersFromRequest(req)

    if (req.method === 'GET') {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined
      const type = typeof req.query.type === 'string' ? req.query.type : undefined
      const where = [
        status ? `(Status,eq,${status})` : null,
        type ? `(Type,eq,${type})` : null,
      ].filter(Boolean).join('~and')
      // Paginate (devnote #90) — the devnotes table is at 90+ rows
      // and growing; PostgREST caps single-page at 1000. listAllRecords
      // loops until isLastPage. limit param is no longer relevant.
      const result = await listAllRecords(tableId, {
        where: where || undefined,
        sort: '-CreatedAt',
      }, auth)
      // The app-settings row (api/_lib/settings-route.ts) is not a note.
      const list = (result.list as Array<{ Type?: string }>).filter((r) => r.Type !== 'app-settings')
      res.status(200).json({ list, pageInfo: result.pageInfo })
      return
    }

    if (req.method === 'POST') {
      const body = req.body as Record<string, unknown>

      // Pipe any inline data URLs through storage. We tolerate per-image
      // upload failures so the bug report itself isn't lost — partial
      // attachments beat losing the whole row. Failed uploads are reported in
      // the response so the UI can surface a soft warning.
      const attachments: NocoAttachmentMeta[] = []
      const uploadFailures: string[] = []
      const rawAttachments = Array.isArray(body.attachmentDataUrls)
        ? (body.attachmentDataUrls as unknown[])
        : []
      for (const item of rawAttachments) {
        if (typeof item !== 'string' || !item.startsWith('data:')) continue
        try {
          const meta = await uploadDataUrl(item, 'devnote-attachments', auth)
          attachments.push(meta)
        } catch (err) {
          uploadFailures.push(err instanceof Error ? err.message : String(err))
        }
      }

      const fields: Record<string, unknown> = {
        Title: String(body.title ?? '').trim() || 'Untitled',
        Description: body.description ?? '',
        Type: body.type ?? 'note',
        Severity: body.severity ?? 'medium',
        Status: 'open',
        // Source: 'ai' / 'manual' / 'auto'. 'auto' lands here from the
        // client-side errorReporter when a red banner in chat fires
        // (devnote #79). NocoDB's Source column must accept 'auto' as
        // a select value; if it doesn't, the create fails and the
        // reporter swallows silently per its no-recurse contract.
        Source:
          body.source === 'ai' || body.source === 'auto'
            ? body.source
            : 'manual',
        Page: body.page ?? '',
        UserAgent: body.userAgent ?? '',
      }
      if (attachments.length) fields.Attachment = attachments

      const created = await createRecord(tableId, fields, auth)
      res.status(201).json({
        ...(created as Record<string, unknown>),
        ...(uploadFailures.length ? { _uploadWarnings: uploadFailures } : {}),
      })
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
