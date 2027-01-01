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
 * Convert a local-date range (YYYY-MM-DD, inclusive on both ends) plus
 * the user's signed UTC-offset minutes into the UTC instant boundaries
 * that exactly cover those calendar days IN THE USER'S TZ (devnote
 * #131b).
 *
 * Why this matters: the FoodEntries.DateTime column stores REAL UTC
 * instants. Filtering by "calendar day" requires translating the
 * user's intended local day into a UTC instant range first. The old
 * fetchBounds ±1-day-widening + server-side exactDate filter + client
 * post-filter dance worked when the boundary code was correct, but
 * was fragile to upper-bound-midnight-cutoff bugs (the user's pot roast at
 * 2026-06-13T00:57Z = 20:57 EDT June 12 was being dropped by the
 * server before the client could post-filter it back in). This
 * helper makes the intent precise: ask the server for "the user's
 * local June 12" and let it compute the right UTC instant range
 * exactly once.
 *
 * Example — EDT (offsetMinutes = -240) viewing local June 12:
 *   localDayToUtcRange('2026-06-12', '2026-06-12', -240)
 *     → { gte: '2026-06-12T04:00:00.000Z', lte: '2026-06-13T03:59:59.999Z' }
 *
 * Range covers wall-clock 00:00:00.000 → 23:59:59.999 LOCAL in the
 * supplied TZ, then converted to absolute instants. Pass identical
 * `localFrom` / `localTo` for day view; pass a range for week/month.
 */
export function localDayToUtcRange(
  localFrom: string,
  localTo: string,
  offsetMinutes: number,
): { gte: string; lte: string } {
  function utcInstant(date: string, hh: number, mm: number, ss: number, ms: number): string {
    const [y, m, d] = date.split('-').map(Number)
    // Treat the supplied wall-clock as the user's local time, then
    // subtract the offset to get the UTC instant. Date.UTC takes the
    // numbers literally (no DST, no local-zone interpretation), so we
    // can mathematically derive the absolute instant from the offset.
    const utcMs = Date.UTC(y, (m ?? 1) - 1, d ?? 1, hh, mm, ss, ms) - offsetMinutes * 60_000
    return new Date(utcMs).toISOString()
  }
  return {
    gte: utcInstant(localFrom, 0, 0, 0, 0),
    lte: utcInstant(localTo, 23, 59, 59, 999),
  }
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
