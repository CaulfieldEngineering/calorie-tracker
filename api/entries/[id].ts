import type { VercelRequest, VercelResponse } from '@vercel/node'
import { deleteRecord, getAuthHeadersFromRequest, listRecords, tableIds, updateRecord } from '../_lib/supabase.js'
import { AGENT_SOURCE, agentAuth, buildAgentPatch } from '../_lib/agent.js'
import { requireAccess } from '../_lib/access.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  const id = Number(req.query.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: 'invalid id' })
    return
  }

  try {
    const tableId = tableIds.foodEntries()
    const auth = getAuthHeadersFromRequest(req)

    // Claude agent mode (docs/claude-access.md). No x-agent-token header =
    // the app's normal path below, unchanged.
    const agent = agentAuth(req)
    if (agent === 'bad') {
      res.status(401).json({ error: 'bad agent token' })
      return
    }
    if (agent === 'ok') {
      await handleAgent(req, res, tableId, id, auth)
      return
    }

    if (req.method === 'PATCH') {
      const body = req.body as Record<string, unknown>
      const updated = await updateRecord(tableId, id, body, auth)
      res.status(200).json(updated)
      return
    }

    if (req.method === 'DELETE') {
      await deleteRecord(tableId, id, auth)
      res.status(204).end()
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}

/**
 * Agent GET / PATCH / DELETE on one entry. An agent may only change or
 * delete rows it created (Source = 'claude') unless the request carries
 * `?force=1`, which is reserved for when Joe explicitly asks Claude to
 * change one of his own entries.
 */
async function handleAgent(
  req: VercelRequest,
  res: VercelResponse,
  tableId: string,
  id: number,
  auth: ReturnType<typeof getAuthHeadersFromRequest>,
): Promise<void> {
  const readRow = async () =>
    (await listRecords<Record<string, unknown>>(tableId, { where: `(Id,eq,${id})`, limit: 1 }, auth)).list[0]

  const before = await readRow()
  if (!before) {
    res.status(404).json({ error: `entry ${id} not found` })
    return
  }
  if (req.method === 'GET') {
    res.status(200).json({ entry: before })
    return
  }

  const force = req.query.force === '1' || req.query.force === 'true'
  if (before.Source !== AGENT_SOURCE && !force) {
    res.status(403).json({
      error: `entry ${id} was not created by Claude; refusing without force=1 (only when Joe asks)`,
    })
    return
  }

  if (req.method === 'PATCH') {
    const built = buildAgentPatch((req.body ?? {}) as Record<string, unknown>)
    if (built.errors) {
      res.status(400).json({ error: `missing/invalid: ${built.errors.join(', ')}` })
      return
    }
    await updateRecord(tableId, id, built.fields, auth)
    res.status(200).json({ before, entry: await readRow() })
    return
  }

  if (req.method === 'DELETE') {
    await deleteRecord(tableId, id, auth)
    res.status(200).json({ deleted: id, before })
    return
  }

  res.status(405).json({ error: 'method not allowed' })
}
