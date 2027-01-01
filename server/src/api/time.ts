/**
 * Server-side mirror of src/lib/time.ts. Vercel serverless can't import
 * directly across the api/ ↔ src/ tsconfig boundary, so the timezone
 * helpers are duplicated. Keep both copies in sync — the contract they
 * implement (devnote #41 fix) is a single conceptual rule.
 *
 * Storage: FoodEntries.DateTime is REAL UTC. Filtering by the user's
 * LOCAL day requires fetching a UTC-date window wider by ±1 day, then
 * post-filtering each entry by its local date computed via the offset
 * carried in the clientNow ISO.
 */

export interface ClientNow {
  localDate: string
  localTime: string
  offsetMinutes: number
}

export function parseClientNow(iso: string | undefined): ClientNow | null {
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

export function entryLocalDate(rawDateTime: string, offsetMinutes: number): string {
  const iso = rawDateTime.includes('T') ? rawDateTime : rawDateTime.replace(' ', 'T')
  const ms = Date.parse(iso)
  if (isNaN(ms)) return ''
  const shifted = new Date(ms + offsetMinutes * 60_000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const day = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * Local wall-clock "HH:MM" for a timestamp stored as real UTC. Server-only
 * (no src/ twin): the client formats with `toLocaleTimeString`, which already
 * renders in the browser's zone. Here there is no ambient local zone — Vercel
 * runs in UTC — so every clock the model reads must be derived from the
 * offset the client sent.
 */
export function entryLocalTime(rawDateTime: string, offsetMinutes: number): string {
  const iso = rawDateTime.includes('T') ? rawDateTime : rawDateTime.replace(' ', 'T')
  const ms = Date.parse(iso)
  if (isNaN(ms)) return ''
  const shifted = new Date(ms + offsetMinutes * 60_000)
  const hh = String(shifted.getUTCHours()).padStart(2, '0')
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/**
 * Convert a local-date range (YYYY-MM-DD, inclusive on both ends)
 * plus the user's signed UTC-offset minutes into the UTC instant
 * boundaries that exactly cover those calendar days IN THE USER'S TZ
 * (devnote #131b). Mirror of `src/lib/time.ts` — see that file for the
 * full rationale; this is the server copy because the api/ ↔ src/
 * tsconfig boundary doesn't share modules.
 *
 * Example — EDT (offsetMinutes = -240) viewing local June 12:
 *   localDayToUtcRange('2026-06-12', '2026-06-12', -240)
 *     → { gte: '2026-06-12T04:00:00.000Z', lte: '2026-06-13T03:59:59.999Z' }
 */
export function localDayToUtcRange(
  localFrom: string,
  localTo: string,
  offsetMinutes: number,
): { gte: string; lte: string } {
  function utcInstant(date: string, hh: number, mm: number, ss: number, ms: number): string {
    const [y, m, d] = date.split('-').map(Number)
    const utcMs = Date.UTC(y, (m ?? 1) - 1, d ?? 1, hh, mm, ss, ms) - offsetMinutes * 60_000
    return new Date(utcMs).toISOString()
  }
  return {
    gte: utcInstant(localFrom, 0, 0, 0, 0),
    lte: utcInstant(localTo, 23, 59, 59, 999),
  }
}

export function shiftDateString(yyyyMmDd: string, days: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + days)
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}
