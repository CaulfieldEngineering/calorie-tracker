/**
 * Time helpers for the calorie tracker.
 *
 * **Storage convention** (verified against live NocoDB data):
 *  - The `DateTime` column on FoodEntries holds REAL UTC timestamps,
 *    serialised as `YYYY-MM-DD HH:mm:ss+00:00`.
 *  - The `clientNow` field that the client sends to /api/chat is a
 *    local-wall-clock-with-offset ISO, e.g. `2026-05-07T01:58:00-04:00`.
 *    Server uses it to (a) label the AI's "current local time" and
 *    (b) compute the user's local-day window when filtering.
 *
 * **Filtering rule** (devnote #41):
 *  - NocoDB's `where=` only supports DATE-level comparison on DateTime
 *    columns (the `exactDate` sub-op). Plain timestamp `ge`/`le` returns
 *    nothing — verified empirically. So we cannot ask NocoDB for "all
 *    entries in this UTC range".
 *  - To honour the user's LOCAL day, fetch a UTC-date range that's wider
 *    by 1 day on each side (covers any local offset up to ±24h), then
 *    post-filter in JS via `entryLocalDate(rawDateTime, offsetMinutes)`.
 *  - All three resolvers use the SAME offsetMinutes derived from clientNow
 *    (or `localOffsetMinutes()` on the client) so they agree:
 *      1. Diary range bounds (the fetch window)
 *      2. Diary day-grouping (which meal section an entry belongs to)
 *      3. Server "today's entries" context for the AI prompt
 *      4. AI's list_entries tool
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

/** Parse a NocoDB-shaped datetime (`YYYY-MM-DD HH:mm:ss[+TZ]` or full ISO) to Date. */
export function parseEntryDateTime(value: string): Date {
  const iso = value.includes('T') ? value : value.replace(' ', 'T')
  return new Date(iso)
}

/** The signed offset of the local timezone in minutes (positive east of UTC). */
export function localOffsetMinutes(d: Date = new Date()): number {
  return -d.getTimezoneOffset()
}

/**
 * Compute the local-timezone date (YYYY-MM-DD) of an entry whose DateTime
 * is stored as real UTC. We shift the parsed instant by the offset, then
 * read the UTC components — their date IS the local date.
 *
 * Example: entry "2026-05-07 01:58:00+00:00" with EDT offset (-240 min)
 * → shifted instant = May 6 21:58 UTC → returned date "2026-05-06".
 */
export function entryLocalDate(rawDateTime: string, offsetMinutes: number): string {
  const d = parseEntryDateTime(rawDateTime)
  if (isNaN(d.getTime())) return ''
  const shifted = new Date(d.getTime() + offsetMinutes * 60_000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const day = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Local hour-of-day (0..23.999) for an entry stored as real UTC. */
export function entryLocalHour(rawDateTime: string, offsetMinutes: number): number {
  const d = parseEntryDateTime(rawDateTime)
  if (isNaN(d.getTime())) return 0
  const shifted = new Date(d.getTime() + offsetMinutes * 60_000)
  return shifted.getUTCHours() + shifted.getUTCMinutes() / 60
}

/** Add n calendar days to a YYYY-MM-DD string. */
export function shiftDateString(yyyyMmDd: string, days: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + days)
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

/**
 * Parse a clientNow ISO ("YYYY-MM-DDTHH:mm:ss±HH:MM" or with `Z`) into the
 * local date + offset. Used server-side and shared with the client to keep
 * TZ logic in one place.
 */
export function parseClientNow(
  iso: string | undefined,
): { localDate: string; localTime: string; offsetMinutes: number } | null {
  if (!iso) return null
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?/)
  if (!m) return null
  const [, date, time, tz] = m
  let offsetMinutes = 0
  if (tz && tz !== 'Z') {
    const tzMatch = tz.match(/([+-])(\d{2}):?(\d{2})/)
    // Guard every capture group (#152) — a malformed offset suffix
    // (e.g. a short "+04" form) must fall back to offset 0 rather
    // than poison downstream date math with NaN.
    if (tzMatch && tzMatch[1] && tzMatch[2] && tzMatch[3]) {
      const sign = tzMatch[1] === '+' ? 1 : -1
      const hours = parseInt(tzMatch[2], 10)
      const minutes = parseInt(tzMatch[3], 10)
      if (Number.isFinite(hours) && Number.isFinite(minutes)) {
        offsetMinutes = sign * (hours * 60 + minutes)
      }
    }
  }
  return { localDate: date, localTime: time, offsetMinutes }
}
