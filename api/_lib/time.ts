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

export function shiftDateString(yyyyMmDd: string, days: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + days)
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}
