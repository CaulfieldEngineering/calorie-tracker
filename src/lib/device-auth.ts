/**
 * Per-device API key (2026-10-26 lockdown; server side in api/_lib/access.ts,
 * write-up in docs/claude-access.md).
 *
 * Each device (the iOS app's WebView, a desktop browser) has a random device
 * id and, once enrolled, a key that every /api request carries as
 * `x-device-key`. Both live in localStorage, so a paired device never asks
 * again. While the server is not enforcing yet, enrollment is automatic on
 * first load; once it is, an unpaired device shows the pairing screen
 * (DeviceGate) and needs a one-time approval code from Claude.
 *
 * No secret ships in the bundle: the key is issued by the server per device.
 */

const ID_KEY = 'ct.device.id'
const KEY_KEY = 'ct.device.key'
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export const DEVICE_UNPAIRED_EVENT = 'ct:device-unpaired'

function read(k: string): string | null {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}

function write(k: string, v: string | null): void {
  try {
    if (v == null) localStorage.removeItem(k)
    else localStorage.setItem(k, v)
  } catch {
    /* storage unavailable — the device simply stays unpaired */
  }
}

export function getDeviceId(): string {
  let id = read(ID_KEY)
  if (id && /^[0-9A-HJKMNP-TV-Z]{10}$/.test(id)) return id
  const bytes = new Uint8Array(10)
  crypto.getRandomValues(bytes)
  id = Array.from(bytes, (b) => B32[b % 32]).join('')
  write(ID_KEY, id)
  return id
}

/** Device id formatted for reading aloud / typing: ABCDE-FGHJK. */
export function formatDeviceCode(id: string): string {
  return `${id.slice(0, 5)}-${id.slice(5)}`
}

export function getDeviceKey(): string | null {
  const k = read(KEY_KEY)
  // A key minted for a different id (storage partially restored) is useless.
  return k && k.startsWith(`${getDeviceId()}.`) ? k : null
}

export function clearDeviceKey(): void {
  write(KEY_KEY, null)
}

export type EnrollResult = 'ok' | 'approval_required' | 'wrong_code' | 'error'

/**
 * Ask the server for this device's key. Without `approval` this only
 * succeeds while the server is not enforcing (automatic enrollment).
 * Uses bare fetch, not api.ts request(), so it never recurses through the
 * auth-header / unpaired handling.
 */
export async function enrollDevice(approval?: string): Promise<EnrollResult> {
  try {
    const res = await fetch('/api/access', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: getDeviceId(), ...(approval ? { approval } : {}) }),
    })
    if (res.ok) {
      const j = (await res.json()) as { key?: string }
      if (j.key && j.key.startsWith(`${getDeviceId()}.`)) {
        write(KEY_KEY, j.key)
        return 'ok'
      }
      return 'error'
    }
    if (res.status === 403) {
      const j = (await res.json().catch(() => ({}))) as { error?: string }
      return j.error === 'wrong_approval_code' ? 'wrong_code' : 'approval_required'
    }
    return 'error'
  } catch {
    return 'error'
  }
}

let enrollOnce: Promise<EnrollResult> | null = null

/**
 * One background enrollment per page load, shared by DeviceGate and the
 * api.ts header builder, so a new device's first /api call waits for its
 * key instead of racing ahead without one (and tripping the pairing
 * screen while enrollment is still in flight).
 */
export function ensureEnrolled(): Promise<EnrollResult> {
  if (getDeviceKey()) return Promise.resolve('ok')
  if (!enrollOnce) enrollOnce = enrollDevice()
  return enrollOnce
}

/**
 * Called by api.ts on any 401 whose body says the device isn't paired.
 * Drops a stale key and tells DeviceGate to show the pairing screen.
 */
export function noteUnauthorized(bodyText: string): void {
  if (!/device_auth_required/.test(bodyText)) return
  clearDeviceKey()
  try {
    window.dispatchEvent(new Event(DEVICE_UNPAIRED_EVENT))
  } catch {
    /* non-browser test env */
  }
}
