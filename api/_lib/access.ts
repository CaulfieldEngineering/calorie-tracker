import { createHmac, timingSafeEqual } from 'node:crypto'
import { agentAuth } from './agent.js'

/**
 * API access control (2026-10-26, Joe: "Yeah you can lock it down").
 * See docs/claude-access.md → "Who can call the API".
 *
 * Before this, every /api/* route ran as Supabase service_role for anyone
 * who knew the URL. Now a caller needs ONE of:
 *
 *  - a DEVICE KEY (`x-device-key`), held in the app's localStorage on each of
 *    Joe's devices. Keys are stateless: `<deviceId>.<HMAC(secret, deviceId)>`,
 *    so nothing is stored server-side and no Vercel env var is needed. The
 *    HMAC secret is `DEVICE_KEY_SECRET` when set, else the server-only
 *    SUPABASE_SERVICE_ROLE_KEY (never in the bundle).
 *  - the CLAUDE AGENT TOKEN (`x-agent-token`, see agent.ts).
 *
 * A Supabase `Authorization: Bearer` JWT is deliberately NOT a credential
 * here: with SUPABASE_ANON_KEY unset the adapter falls back to service_role
 * for any Bearer header, so accepting one would be a bypass.
 *
 * Enrollment (api/access.ts): while ENFORCE is off, a device without a key
 * gets one automatically on first load. Once enforcing, a new device (or one
 * whose storage was wiped) shows a pairing screen with its device code; Claude
 * runs `cal.mjs approve <code>` and Joe types the 8-character approval code
 * once. Nothing is ever re-entered on a paired device.
 *
 * Escape hatches: `API_AUTH_ENFORCE=0` in Vercel env turns enforcement off
 * without a deploy; `REVOKED_DEVICES=ID1,ID2` revokes single devices;
 * changing DEVICE_KEY_SECRET revokes all of them.
 */

/** Step 2 of the rollout (2026-10-26): data routes require a key. */
const ENFORCE = true

/**
 * Until this instant a device WITHOUT a key can still enroll itself with no
 * approval code, so Joe's phone and browsers pick up a key silently the next
 * time he opens the app, instead of meeting a pairing screen. After it,
 * enrollment needs an approval code from Claude. Trade-off, stated plainly:
 * until then someone who read the bundle could also enroll; the window is
 * kept short for that reason.
 */
const ENROLL_OPEN_UNTIL = Date.parse('2026-10-29T12:00:00-04:00')

export function enforcing(): boolean {
  if (process.env.API_AUTH_ENFORCE === '0') return false
  if (process.env.API_AUTH_ENFORCE === '1') return true
  return ENFORCE
}

/** May a device get a key without an approval code right now? */
export function enrollmentOpen(now = Date.now()): boolean {
  if (process.env.API_ENROLL_OPEN === '1') return true
  if (process.env.API_ENROLL_OPEN === '0') return false
  return !enforcing() || now < ENROLL_OPEN_UNTIL
}

const DEVICE_ID_RE = /^[0-9A-HJKMNP-TV-Z]{10}$/

export function isDeviceId(v: unknown): v is string {
  return typeof v === 'string' && DEVICE_ID_RE.test(v)
}

function secret(): string {
  const s = process.env.DEVICE_KEY_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!s) throw new Error('DEVICE_KEY_SECRET / SUPABASE_SERVICE_ROLE_KEY not configured')
  return s
}

function mac(purpose: string, deviceId: string): Buffer {
  return createHmac('sha256', secret()).update(`ct-${purpose}-v1:${deviceId}`).digest()
}

export function deviceKeyFor(deviceId: string): string {
  return `${deviceId}.${mac('device', deviceId).toString('base64url')}`
}

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** 8-char Crockford base32 approval code (40 bits) for pairing a device. */
export function approvalCodeFor(deviceId: string): string {
  const b = mac('approve', deviceId)
  // 40 bits fits exactly in a double; plain arithmetic, no BigInt.
  let v = 0
  for (let i = 0; i < 5; i++) v = v * 256 + b[i]
  let out = ''
  for (let i = 0; i < 8; i++) {
    out = B32[v % 32] + out
    v = Math.floor(v / 32)
  }
  return out
}

export function checkApprovalCode(deviceId: string, code: unknown): boolean {
  if (typeof code !== 'string') return false
  const norm = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  const want = approvalCodeFor(deviceId)
  return norm.length === want.length && timingSafeEqual(Buffer.from(norm), Buffer.from(want))
}

function revoked(): Set<string> {
  return new Set((process.env.REVOKED_DEVICES ?? '').split(',').map((s) => s.trim()).filter(Boolean))
}

/** Returns the device id when the key is valid and not revoked, else null. */
export function verifyDeviceKey(key: unknown): string | null {
  if (typeof key !== 'string') return null
  const dot = key.indexOf('.')
  if (dot < 0) return null
  const id = key.slice(0, dot)
  if (!isDeviceId(id) || revoked().has(id)) return null
  const want = Buffer.from(deviceKeyFor(id))
  const got = Buffer.from(key)
  return got.length === want.length && timingSafeEqual(got, want) ? id : null
}

interface RequestLike {
  headers?: Record<string, string | string[] | undefined>
  url?: string
}

function header(req: RequestLike, name: string): string | undefined {
  const raw = req.headers?.[name]
  return (Array.isArray(raw) ? raw[0] : raw)?.trim() || undefined
}

export type Caller =
  | { ok: true; who: 'agent' | 'device' | 'open'; deviceId?: string }
  | { ok: false; error: 'device_auth_required' | 'bad_agent_token' }

export function identifyCaller(req: RequestLike): Caller {
  const agent = agentAuth(req)
  if (agent === 'ok') return { ok: true, who: 'agent' }
  if (agent === 'bad') return { ok: false, error: 'bad_agent_token' }
  const deviceId = verifyDeviceKey(header(req, 'x-device-key'))
  if (deviceId) return { ok: true, who: 'device', deviceId }
  if (!enforcing()) return { ok: true, who: 'open' }
  return { ok: false, error: 'device_auth_required' }
}

interface ResponseLike {
  status(code: number): { json(body: unknown): unknown }
}

const _openLogged = new Set<string>()

/**
 * Gate for every /api handler. Returns true when the request may proceed;
 * otherwise it has already sent the 401. Usage, first line of a handler:
 *   if (!requireAccess(req, res)) return
 */
export function requireAccess(req: RequestLike, res: ResponseLike): boolean {
  const c = identifyCaller(req)
  if (c.ok) {
    if (c.who === 'open') {
      // Step-1 visibility: which routes still see key-less callers.
      const path = (req.url ?? '').split('?')[0]
      if (!_openLogged.has(path)) {
        _openLogged.add(path)
        console.warn(`[access] key-less request allowed (not enforcing yet): ${path}`)
      }
    }
    return true
  }
  res.status(401).json({
    error: c.error,
    message: c.error === 'bad_agent_token' ? 'bad agent token' : 'This device is not paired with the app.',
  })
  return false
}
