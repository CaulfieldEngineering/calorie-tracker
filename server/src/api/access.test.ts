import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import {
  approvalCodeFor,
  enrollmentOpen,
  checkApprovalCode,
  deviceKeyFor,
  identifyCaller,
  requireAccess,
  verifyDeviceKey,
} from './access'

const ID = 'ABCDE12345'

function fakeRes() {
  const r = { code: 0, body: undefined as unknown }
  return {
    r,
    res: { status: (c: number) => ({ json: (b: unknown) => { r.code = c; r.body = b } }) },
  }
}

describe('device keys', () => {
  beforeEach(() => {
    process.env.DEVICE_KEY_SECRET = 'test-secret'
  })
  afterEach(() => {
    delete process.env.DEVICE_KEY_SECRET
    delete process.env.API_AUTH_ENFORCE
    delete process.env.REVOKED_DEVICES
    delete process.env.CLAUDE_AGENT_TOKEN_SHA256
  })

  it('verifies its own keys and rejects tampering, other secrets and revoked ids', () => {
    const key = deviceKeyFor(ID)
    expect(verifyDeviceKey(key)).toBe(ID)
    expect(verifyDeviceKey(key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A'))).toBeNull()
    expect(verifyDeviceKey(`ZZZZZ99999.${key.split('.')[1]}`)).toBeNull()
    expect(verifyDeviceKey('garbage')).toBeNull()
    process.env.REVOKED_DEVICES = ID
    expect(verifyDeviceKey(key)).toBeNull()
    delete process.env.REVOKED_DEVICES
    process.env.DEVICE_KEY_SECRET = 'other'
    expect(verifyDeviceKey(key)).toBeNull()
  })

  it('approval codes are 8 chars, device-specific and forgiving of dashes/case', () => {
    const code = approvalCodeFor(ID)
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
    expect(approvalCodeFor('ABCDE12346')).not.toBe(code)
    expect(checkApprovalCode(ID, `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase())).toBe(true)
    expect(checkApprovalCode(ID, 'AAAAAAAA')).toBe(code === 'AAAAAAAA')
    expect(checkApprovalCode(ID, undefined)).toBe(false)
  })

  it('not enforcing: key-less callers pass; enforcing: they get 401, keyed/agent pass', () => {
    process.env.API_AUTH_ENFORCE = '0'
    expect(identifyCaller({ headers: {} })).toEqual({ ok: true, who: 'open' })

    process.env.API_AUTH_ENFORCE = '1'
    const { r, res } = fakeRes()
    expect(requireAccess({ headers: {} }, res)).toBe(false)
    expect(r.code).toBe(401)
    expect(JSON.stringify(r.body)).toMatch(/device_auth_required/)

    // A Bearer header alone is not a credential (it would fall back to service_role).
    expect(identifyCaller({ headers: { authorization: 'Bearer x' } }).ok).toBe(false)

    expect(identifyCaller({ headers: { 'x-device-key': deviceKeyFor(ID) } })).toEqual({
      ok: true, who: 'device', deviceId: ID,
    })

    process.env.CLAUDE_AGENT_TOKEN_SHA256 = createHash('sha256').update('tok').digest('hex')
    expect(identifyCaller({ headers: { 'x-agent-token': 'tok' } })).toEqual({ ok: true, who: 'agent' })
    expect(identifyCaller({ headers: { 'x-agent-token': 'nope' } }).ok).toBe(false)
  })
})

it('enrollment window: open before the cutoff, closed after, env overrides', () => {
  delete process.env.API_AUTH_ENFORCE
  delete process.env.API_ENROLL_OPEN
  expect(enrollmentOpen(Date.parse('2026-10-27T00:00:00Z'))).toBe(true)
  expect(enrollmentOpen(Date.parse('2026-10-30T00:00:00Z'))).toBe(false)
  process.env.API_ENROLL_OPEN = '1'
  expect(enrollmentOpen(Date.parse('2027-01-01T00:00:00Z'))).toBe(true)
  delete process.env.API_ENROLL_OPEN
  process.env.API_AUTH_ENFORCE = '0'
  expect(enrollmentOpen(Date.parse('2027-01-01T00:00:00Z'))).toBe(true)
  delete process.env.API_AUTH_ENFORCE
})
