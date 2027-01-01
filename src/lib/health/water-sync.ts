/**
 * Water between the home server and Apple Health, both ways, each amount once:
 *  - what Apple Health holds from elsewhere (a bottle) is sent whole for the last 30 days, so edits and deletions follow;
 *  - what was added here is written to Apple Health, marked with its own Id. Marked samples are never read back.
 * It runs at launch, when the app comes back, every minute while it is open, and after a change.
 */
import { confirmedWater, sendHealthWater, WATER_EVENT, waterChanged } from '../api'
import { localDate, shiftDateString } from '../time'
import { isHealthConnected, isHealthNativePlatform } from './connection'
import { health } from './index'

const DAYS = 30
const midnight = (day: string) => new Date(`${day}T00:00:00`)
let sent = '', written = '', running = false, again = false

export async function syncWater(): Promise<void> {
  if (!isHealthNativePlatform() || !isHealthConnected()) return
  if (running) { again = true; return }
  running = true
  try {
    do {
      again = false
      const today = localDate(), first = shiftDateString(today, 1 - DAYS)
      const from = midnight(first), to = midnight(shiftDateString(today, 1))
      const samples = (await health.readWater(from, to)).sort((a, b) => a.date.localeCompare(b.date) || a.uuid.localeCompare(b.uuid))
      const mark = JSON.stringify([from, samples])
      if (mark !== sent) {
        const r = await sendHealthWater(from, to, samples)
        sent = mark
        if (r.added || r.removed) waterChanged()
      }
      const mine = (await confirmedWater(first, today)).filter((w) => !w.HKUUID && new Date(w.Date) >= from && new Date(w.Date) < to).map((w) => ({ id: String(w.Id), date: w.Date, ml: w.Ml }))
      const now = JSON.stringify([from, mine])
      if (now !== written) { await health.reconcileWater(from, to, mine); written = now }
    } while (again)
  } catch { /* no connection, a locked phone, or not allowed: the next round tries again */ } finally { running = false }
}
/** After connecting or "Sync now": look at everything again. */
export function resyncWater(): Promise<void> { sent = ''; written = ''; return syncWater() }

let started = false
export function startWaterSync() {
  if (started || !isHealthNativePlatform()) return
  started = true
  const go = () => { if (document.visibilityState === 'visible') void syncWater() }
  go()
  document.addEventListener('visibilitychange', go)
  window.addEventListener(WATER_EVENT, go)
  setInterval(go, 60_000)
}
