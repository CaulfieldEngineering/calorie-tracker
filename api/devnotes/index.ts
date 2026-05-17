import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  createRecord,
  listRecords,
  tableIds,
  uploadDataUrl,
  type NocoAttachmentMeta,
} from '../_lib/nocodb.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const tableId = tableIds.devNotes()

    if (req.method === 'GET') {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined
      const type = typeof req.query.type === 'string' ? req.query.type : undefined
      const where = [
        status ? `(Status,eq,${status})` : null,
        type ? `(Type,eq,${type})` : null,
      ].filter(Boolean).join('~and')
      const result = await listRecords(tableId, {
        where: where || undefined,
        sort: '-CreatedAt',
        limit: 200,
      })
      res.status(200).json(result)
      return
    }

    if (req.method === 'POST') {
      const body = req.body as Record<string, unknown>

      // Pipe any inline data URLs through NocoDB storage. We tolerate per-image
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
          const meta = await uploadDataUrl(item, 'devnote-attachments')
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

      const created = await createRecord(tableId, fields)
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
