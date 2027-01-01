import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  approvalCodeFor,
  checkApprovalCode,
  deviceKeyFor,
  enforcing,
  enrollmentOpen,
  identifyCaller,
  isDeviceId,
} from './access.ts'

/**
 * Device pairing (see api/_lib/access.ts). Served at /api/access through a
 * vercel.json rewrite into the entries function (/api/entries?__route=access)
 * rather than as its own function file: the project is at Vercel Hobby's
 * 12-function cap, and a 13th file made the 2026-10-26 deploy fail.
 *
 * GET  /api/access
 *   → { enforcing, caller } — what the server thinks of this request.
 * GET  /api/access?approve=<deviceId>   (agent token required)
 *   → { deviceId, approval } — the code the user types on a new device.
 * POST /api/access  { deviceId, approval? }
 *   → { key } — not enforcing: issued to anyone (step-1 auto-enroll);
 *     enforcing: only with the matching approval code, else 403.
 */
export async function accessHandler(req: VercelRequest, res: VercelResponse) {
  try {
    const caller = identifyCaller(req)

    if (req.method === 'GET') {
      const approve = req.query.approve
      if (approve !== undefined) {
        if (!caller.ok || caller.who !== 'agent') {
          res.status(401).json({ error: 'agent token required' })
          return
        }
        const id = String(approve).toUpperCase().replace(/[\s-]/g, '')
        if (!isDeviceId(id)) {
          res.status(400).json({ error: 'invalid device code' })
          return
        }
        console.log(`[access] approval code issued for device ${id}`)
        res.status(200).json({ deviceId: id, approval: approvalCodeFor(id) })
        return
      }
      res.status(200).json({
        enforcing: enforcing(),
        enrollmentOpen: enrollmentOpen(),
        caller: caller.ok ? caller.who : caller.error,
        ...(caller.ok && caller.deviceId ? { deviceId: caller.deviceId } : {}),
      })
      return
    }

    if (req.method === 'POST') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const id = typeof body.deviceId === 'string' ? body.deviceId.toUpperCase() : ''
      if (!isDeviceId(id)) {
        res.status(400).json({ error: 'invalid deviceId' })
        return
      }
      const approved = checkApprovalCode(id, body.approval)
      if (!enrollmentOpen() && !approved) {
        res.status(403).json({
          error: body.approval ? 'wrong_approval_code' : 'approval_required',
          message: 'This device needs an approval code.',
        })
        return
      }
      const ua = String(req.headers['user-agent'] ?? '').slice(0, 120)
      console.log(`[access] device ${id} enrolled (${approved ? 'approval code' : 'open enrollment'}) ua="${ua}"`)
      res.status(200).json({ key: deviceKeyFor(id) })
      return
    }

    res.status(405).json({ error: 'method not allowed' })
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
  }
}
