/**
 * A change sent with an `x-request-key` happens once. The phone keeps a change until it has an answer and sends it again
 * with the same key when it had none, so the second sending must give back the first one's answer and make nothing new.
 *  - a finished request: its stored answer is replayed (the `done` table, read and written in main.ts);
 *  - one that stopped half way: each row it had made is found again by its place in the request (the `made` table).
 */
import { AsyncLocalStorage } from 'node:async_hooks'

const current = new AsyncLocalStorage<{ key: string; n: number }>()

export const KEY_RE = /^[A-Za-z0-9_-]{8,80}$/
export const withKey = <T>(key: string, run: () => Promise<T>): Promise<T> => current.run({ key, n: 0 }, run)

/** The place of the next row this request makes, or null for a request without a key. */
export function nextMade(): { key: string; n: number } | null {
  const c = current.getStore()
  return c ? { key: c.key, n: c.n++ } : null
}
export const requestKey = () => current.getStore()?.key ?? null
