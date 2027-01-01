import { listEntries } from './api'
import { downloadBlobAsFile } from './export-diary-image'
import { entryLocalDate, localDate, localOffsetMinutes, parseEntryDateTime } from './time'
import type { FoodEntry } from './types'

/**
 * "Export all data" (Settings → App).
 *
 * Fetches the full diary history and turns it into two CSVs Excel opens
 * directly:
 *
 *   calorie-tracker-daily-<today>.csv    one row per local day: totals
 *   calorie-tracker-entries-<today>.csv  one row per entry: every field
 *
 * Delivery reuses the Diary-image export pattern (#140): hand the files to
 * the OS share sheet (Web Share Level 2 — on iOS that's AirDrop / Save to
 * Files / Mail / etc.), fall back to plain `<a download>` clicks on browsers
 * without it. That pattern is the one file-out path proven to work inside the
 * WKWebView shell, where synthetic downloads are unreliable.
 *
 * Days are bucketed with the same UTC-shift rule the Diary uses
 * (`entryLocalDate`), so a meal logged at 21:58 EDT counts toward the day it
 * was eaten, not the UTC day it was stored under (#131b bug class).
 */

/** Wide-open lower bound — "everything the table holds". */
const ALL_HISTORY_FROM = '2000-01-01'

function num(v: number | null | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function csvEscape(v: unknown): string {
  const s = v == null ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * Assemble a CSV string. The UTF-8 BOM is load-bearing: without it Excel
 * (Windows especially) assumes a legacy codepage and mangles any non-ASCII
 * character in a title or description.
 */
export function toCsv(header: string[], rows: unknown[][]): string {
  return (
    '\ufeff' +
    [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n') +
    '\r\n'
  )
}

/** Local HH:mm for an entry's stored-UTC DateTime. */
function entryLocalTime(raw: string, offsetMinutes: number): string {
  const d = parseEntryDateTime(raw)
  if (Number.isNaN(d.getTime())) return ''
  return new Date(d.getTime() + offsetMinutes * 60_000).toISOString().slice(11, 16)
}

/** Chronological sort, unparseable dates last so they're visible, not lost. */
function sortByDateTime(entries: FoodEntry[]): FoodEntry[] {
  return [...entries].sort((a, b) => {
    const ta = parseEntryDateTime(a.DateTime).getTime()
    const tb = parseEntryDateTime(b.DateTime).getTime()
    if (Number.isNaN(ta)) return 1
    if (Number.isNaN(tb)) return -1
    return ta - tb
  })
}

/** Per-entry CSV — every field except photos/citations (not tabular data). */
/** Each entry by the clock of its own day, summer or winter. */
const ownOffset = (e: FoodEntry) => localOffsetMinutes(new Date(e.DateTime))
export function buildEntriesCsv(entries: FoodEntry[], offsetMinutes?: number): string {
  const rows = sortByDateTime(entries).map((e) => [
    entryLocalDate(e.DateTime, offsetMinutes ?? ownOffset(e)),
    entryLocalTime(e.DateTime, offsetMinutes ?? ownOffset(e)),
    e.Meal ?? '',
    e.Title ?? '',
    e.Description ?? '',
    num(e.Calories),
    num(e.Protein_g),
    num(e.Carbs_g),
    num(e.Fat_g),
    e.AI_Confidence ?? '',
    e.Id ?? '',
  ])
  return toCsv(
    ['Date', 'Time', 'Meal', 'Title', 'Description', 'Calories', 'Protein_g', 'Carbs_g', 'Fat_g', 'AI_Confidence', 'Id'],
    rows,
  )
}

/** One row per local day: macro totals + how many entries produced them. */
export function buildDailyCsv(entries: FoodEntry[], offsetMinutes?: number): string {
  const byDay = new Map<string, { cal: number; p: number; c: number; f: number; n: number }>()
  for (const e of entries) {
    const day = entryLocalDate(e.DateTime, offsetMinutes ?? ownOffset(e))
    if (!day) continue
    const acc = byDay.get(day) ?? { cal: 0, p: 0, c: 0, f: 0, n: 0 }
    acc.cal += num(e.Calories)
    acc.p += num(e.Protein_g)
    acc.c += num(e.Carbs_g)
    acc.f += num(e.Fat_g)
    acc.n += 1
    byDay.set(day, acc)
  }
  const round = (n: number) => Math.round(n * 10) / 10
  const rows = [...byDay.keys()].sort().map((d) => {
    const t = byDay.get(d)!
    return [d, round(t.cal), round(t.p), round(t.c), round(t.f), t.n]
  })
  return toCsv(['Date', 'Calories', 'Protein_g', 'Carbs_g', 'Fat_g', 'Entries'], rows)
}

export interface ExportResult {
  entryCount: number
  dayCount: number
  /** 'shared' = OS share sheet shown; 'downloaded' = <a download> fallback. */
  delivery: 'shared' | 'downloaded'
}

/**
 * Hand N files to the OS share sheet, or fall back to sequential downloads.
 * Mirrors `shareBlobAsFile` but for multiple files in one sheet — iOS happily
 * shares several attachments at once, and one sheet beats two.
 * User-cancelling the sheet (AbortError) counts as delivered: the sheet was
 * shown, which is all this layer is responsible for.
 */
export async function deliverFiles(
  files: Array<{ name: string; content: string }>,
): Promise<'shared' | 'downloaded'> {
  const fileObjs = files.map(
    (f) => new File([f.content], f.name, { type: 'text/csv;charset=utf-8' }),
  )
  if (
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: fileObjs })
  ) {
    try {
      await navigator.share({ files: fileObjs })
      return 'shared'
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return 'shared'
      // Real share failure — fall through to downloads rather than dying.
    }
  }
  for (const f of fileObjs) {
    downloadBlobAsFile(f, f.name)
  }
  return 'downloaded'
}

/** Fetch everything and deliver the two CSVs. Throws on fetch failure. */
export async function exportAllData(): Promise<ExportResult> {
  const offset = localOffsetMinutes()
  const today = localDate()
  const entries = await listEntries({ from: ALL_HISTORY_FROM, to: today, offsetMinutes: offset })
  if (entries.length === 0) throw new Error('No entries to export')

  const days = new Set(
    entries.map((e) => entryLocalDate(e.DateTime, ownOffset(e))).filter(Boolean),
  )
  const delivery = await deliverFiles([
    { name: `calorie-tracker-daily-${today}.csv`, content: buildDailyCsv(entries) },
    { name: `calorie-tracker-entries-${today}.csv`, content: buildEntriesCsv(entries) },
  ])
  return { entryCount: entries.length, dayCount: days.size, delivery }
}
