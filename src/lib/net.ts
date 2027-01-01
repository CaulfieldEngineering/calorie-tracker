/**
 * One way to the home server. In the iPhone app the address is built in (VITE_HOME_URL); in a browser it is the page's
 * own. Two kinds of failure matter to the rest of the app: Unreachable (no answer: keep the change, try later) and
 * Refused (the server said no: show it).
 */
import { clearDeviceKey, enrollDevice, getDeviceKey } from './device-auth'

export const HOME = (import.meta.env.VITE_HOME_URL ?? '').replace(/\/$/, '')

export class Unreachable extends Error {
  name = 'Unreachable'
}
export class Refused extends Error {
  name = 'Refused'
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** The address of a photo the server handed out. */
export const fileUrl = (u?: string) => (u && u.startsWith('/') ? HOME + u : u)

type Init = { method?: string; body?: unknown; key?: string; timeout?: number }

async function once(path: string, init: Init): Promise<Response> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  if (init.key) headers['x-request-key'] = init.key
  const device = getDeviceKey()
  if (device) headers['x-device-key'] = device
  try {
    return await fetch(HOME + path, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(init.timeout ?? 15_000) })
  } catch {
    throw new Unreachable('No connection')
  }
}

let listeners: ((up: boolean) => void)[] = []
let up = true
export const isUp = () => up
export function onConnection(fn: (up: boolean) => void): () => void {
  listeners.push(fn)
  return () => { listeners = listeners.filter((f) => f !== fn) }
}
function setUp(v: boolean) {
  if (v === up) return
  up = v
  for (const f of listeners) f(v)
}

export async function call<T>(path: string, init: Init = {}): Promise<T> {
  try {
    if (!getDeviceKey()) await enrollDevice()
    let res = await once(path, init)
    if (res.status === 401) {
      clearDeviceKey()
      if ((await enrollDevice()) === 'ok') res = await once(path, init)
    }
    const text = await res.text().catch(() => { throw new Unreachable('No connection') })
    let body: unknown
    try { body = text ? JSON.parse(text) : undefined } catch { throw new Unreachable('No connection') } // a page of something in between
    setUp(true)
    if (res.ok) return body as T
    const why = (body as { error?: string } | undefined)?.error ?? `error ${res.status}`
    if ([408, 425, 429, 502, 503, 504].includes(res.status)) throw new Unreachable(why)
    throw new Refused(res.status, why)
  } catch (e) {
    if (e instanceof Unreachable) setUp(false)
    throw e
  }
}
