/** This phone's own key to the home server. It is asked for once, kept here, and asked for again if the server forgets it. */
const ID_KEY = 'ct.device.id'
const KEY_KEY = 'ct.device.key'
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function getDeviceId(): string {
  const id = localStorage.getItem(ID_KEY)
  if (id && /^[0-9A-HJKMNP-TV-Z]{10}$/.test(id)) return id
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => B32[b % 32]).join('')
  localStorage.setItem(ID_KEY, fresh)
  return fresh
}

export function getDeviceKey(): string | null {
  const k = localStorage.getItem(KEY_KEY)
  return k && k.startsWith(`${getDeviceId()}.`) ? k : null
}
export const clearDeviceKey = () => localStorage.removeItem(KEY_KEY)

let asking: Promise<'ok' | 'error'> | null = null
/** One request however many calls wait for it. */
export function enrollDevice(): Promise<'ok' | 'error'> {
  asking ??= (async () => {
    try {
      const home = (import.meta.env.VITE_HOME_URL ?? '').replace(/\/$/, '')
      const res = await fetch(`${home}/api/access`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: getDeviceId() }), signal: AbortSignal.timeout(15_000) })
      const key = res.ok ? ((await res.json()) as { key?: string }).key : undefined
      if (!key?.startsWith(`${getDeviceId()}.`)) return 'error'
      localStorage.setItem(KEY_KEY, key)
      return 'ok'
    } catch {
      return 'error'
    } finally {
      asking = null
    }
  })()
  return asking
}
