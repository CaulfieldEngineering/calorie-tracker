import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createRecord, listRecords, tableIds } from '../_lib/nocodb.js'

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
      const fields: Record<string, unknown> = {
        Title: String(body.title ?? '').trim() || 'Untitled',
        Description: body.description ?? '',
        Type: body.type ?? 'note',
        Severity: body.severity ?? 'medium',
        Status: 'open',
        Source: body.source === 'ai' ? 'ai' : 'manual',
        Page: body.page ?? '',
        UserAgent: body.userAgent ?? '',
      }
      const created = await createRecord(tableId, fields)
      res.status(201).json(created)
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
