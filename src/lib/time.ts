/**
 * Time helpers for the calorie tracker.
 *
 * Critical TZ contract:
 *  - NocoDB DateTime cells are stored as naïve wall-clock strings
 *    ("YYYY-MM-DD HH:mm:ss") — they have no timezone attached.
 *  - The user (and the AI logger) consistently writes them in the user's
 *    LOCAL time. Storing UTC would mean late-evening entries land on the
 *    wrong day in the Diary view (the cause of bug #21).
 *  - The client therefore sends `clientNow` to the server as an ISO string
 *    that carries the local offset (`YYYY-MM-DDTHH:mm:ss±HH:MM`). The server
 *    parses the wall-clock portion when computing "today's" date bounds.
 */

/** YYYY-MM-DD in the user's local timezone. */
export function localDate(d: Date = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * Return an ISO-8601 string with the LOCAL wall clock and offset, e.g.
 * "2026-05-07T23:14:09-08:00". Native `Date.toISOString()` always returns
 * UTC, which crosses date boundaries near midnight local — we never want
 * that for diary or today-context queries.
 */
export function localIsoNow(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = d.getFullYear()
  const M = pad(d.getMonth() + 1)
  const D = pad(d.getDate())
  const h = pad(d.getHours())
  const m = pad(d.getMinutes())
  const s = pad(d.getSeconds())
  const offMin = -d.getTimezoneOffset()
  const sign = offMin >= 0 ? '+' : '-'
  const offH = pad(Math.floor(Math.abs(offMin) / 60))
  const offM = pad(Math.abs(offMin) % 60)
  return `${y}-${M}-${D}T${h}:${m}:${s}${sign}${offH}:${offM}`
}

/** Parse a NocoDB-shaped datetime ("YYYY-MM-DD HH:mm:ss" or ISO) to Date. */
export function parseEntryDateTime(value: string): Date {
  const iso = value.includes('T') ? value : value.replace(' ', 'T')
  return new Date(iso)
}
