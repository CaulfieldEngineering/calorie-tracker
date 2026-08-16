import type { FoodEntry, ToolResult } from './types'
import { entryLocalDate, localOffsetMinutes } from './time'

/**
 * Shared localStorage cache for FoodEntry rows (devnote #101 → #106).
 *
 * #101 introduced the cache for Diary fallback during throttle.
 * #106 moved it out of Diary.tsx into this shared module so the
 * chat side can SEED it whenever a tool result returns entry data.
 * That way Joe gets useful Diary state even on a first cold load
 * during throttle (previously the cache was empty until Diary
 * had one successful fetch).
 *
 * Storage shape:
 *   { rows: FoodEntry[], cachedAt: epochMs, from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }
 *
 * Single key, last successful (or merged) fetch wins. Per-range
 * indexing isn't worth the complexity for one user — staleness is
 * surfaced via the cache banner.
 */
const CACHE_KEY = 'diary.entries.lastGood'

interface CachedEntries {
  rows: FoodEntry[]
  cachedAt: number
  from: string
  to: string
}

export function readEntryCache(): CachedEntries | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as CachedEntries
    if (!parsed || !Array.isArray(parsed.rows)) return null
    return parsed
  } catch {
    return null
  }
}

/**
 * Fired on every cache write so interested parties (the home-screen
 * widget bridge, #144) can recompute today's totals. All entry data —
 * Diary fetches, chat tool-result seeds, manual deletions — funnels
 * through writeEntryCache, making this the one reliable change signal.
 *
 * `detail.days` lists the local dates whose entries actually *changed*
 * (Apple Health sync listens for these to know which days to reconcile).
 * It is absent on a plain refresh — a Diary fetch rewrites the cache
 * without anything having changed, and treating that as a mutation would
 * make every page view push to HealthKit.
 */
export const ENTRIES_CHANGED_EVENT = 'ct:entries-changed'

/** Announce changed days without touching the cache. */
function notifyEntriesChanged(days: string[]): void {
  if (days.length === 0) return
  try {
    window.dispatchEvent(
      new CustomEvent(ENTRIES_CHANGED_EVENT, { detail: { days: Array.from(new Set(days)) } }),
    )
  } catch {
    // SSR/test environments without window — best-effort.
  }
}

/** Local days covered by a set of rows — the unit downstream syncs on. */
function daysOf(rows: FoodEntry[]): string[] {
  const offset = localOffsetMinutes()
  const days = new Set<string>()
  for (const r of rows) {
    if (typeof r?.DateTime !== 'string') continue
    const day = entryLocalDate(r.DateTime, offset)
    if (day) days.add(day)
  }
  return Array.from(days)
}

/**
 * Strip the expiring signedUrl/url off each cached photo, keeping `path`
 * (the durable identity the server re-signs from). Mirrors the chat cache's
 * stripImagesForCache. Without this, a cached row served on the throttle /
 * timeout fallback carries a signedUrl that expired ~2h after caching, and
 * the diary renders a broken image. Stripped rows render a clean placeholder
 * until the next healthy server fetch re-supplies a fresh URL (photo-
 * regression fix — the diary cache lacked the protection the chat cache has).
 */
function stripPhotoUrls(rows: FoodEntry[]): FoodEntry[] {
  return rows.map((row) => {
    const raw = row.Photos
    let list: unknown = raw
    if (typeof raw === 'string' && raw) {
      try {
        list = JSON.parse(raw)
      } catch {
        return row
      }
    }
    if (!Array.isArray(list) || list.length === 0) return row
    const stripped = list.map((p) => {
      if (p && typeof p === 'object') {
        const { signedUrl: _s, url: _u, ...rest } = p as Record<string, unknown>
        void _s
        void _u
        return rest
      }
      return p
    })
    return { ...row, Photos: stripped as FoodEntry['Photos'] }
  })
}

export function writeEntryCache(
  rows: FoodEntry[],
  from: string,
  to: string,
  changedDays?: string[],
): void {
  try {
    const payload: CachedEntries = {
      rows: stripPhotoUrls(rows),
      cachedAt: Date.now(),
      from,
      to,
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload))
  } catch {
    // ignore — quota / private mode; cache is best-effort
  }
  try {
    const detail = changedDays?.length ? { days: Array.from(new Set(changedDays)) } : undefined
    window.dispatchEvent(new CustomEvent(ENTRIES_CHANGED_EVENT, { detail }))
  } catch {
    // SSR/test environments without window — best-effort.
  }
}

/**
 * Merge new entries into the existing cache by Id. Used by the
 * chat side when save / update / delete tool calls succeed —
 * mutates the cache the Diary will read next time without losing
 * unrelated rows.
 *
 * - save_food_entry / log_saved_meal → push the new row.
 * - update_food_entry → replace the row with matching Id.
 * - delete_food_entry → remove rows whose Ids appear in
 *   `removeIds`.
 * - list_entries → replace the entire cache with the listed rows
 *   (caller is responsible for setting from/to to the listed
 *   range).
 */
export function mergeIntoCache(
  options:
    | { kind: 'upsert'; rows: FoodEntry[]; alsoChanged?: FoodEntry[]; quiet?: boolean }
    | { kind: 'remove'; ids: number[]; alsoChanged?: FoodEntry[] }
    | { kind: 'replace'; rows: FoodEntry[]; from: string; to: string },
): void {
  if (options.kind === 'replace') {
    writeEntryCache(options.rows, options.from, options.to)
    return
  }
  // Rows the caller knows were touched but which the cache may not hold —
  // e.g. the pre-delete snapshot of an entry on a day that was never cached.
  // Without these, deleting an uncached entry would report no changed days.
  const extraDays = daysOf(options.alsoChanged ?? [])
  // `quiet` marks a cache refresh that reflects no actual change (list_entries
  // returning rows we already had). Downstream syncs must not treat it as one.
  const quiet = options.kind === 'upsert' && options.quiet === true
  const cur = readEntryCache()
  if (!cur) {
    // No existing cache — only "upsert" makes sense; "remove" on
    // empty cache is a no-op.
    if (options.kind === 'upsert' && options.rows.length > 0) {
      const dates = options.rows
        .map((r) => (typeof r.DateTime === 'string' ? r.DateTime.slice(0, 10) : ''))
        .filter(Boolean)
        .sort()
      const from = dates[0] ?? ''
      const to = dates[dates.length - 1] ?? from
      writeEntryCache(
        options.rows,
        from,
        to,
        quiet ? extraDays : [...daysOf(options.rows), ...extraDays],
      )
      return
    }
    // Nothing cached to mutate — but a caller deleting an entry before the
    // cache was ever populated still told us which day changed, and the Apple
    // Health sync has to hear about it or the meal stays in HealthKit forever.
    notifyEntriesChanged(extraDays)
    return
  }
  let next = cur.rows
  let changedDays: string[] = []
  if (options.kind === 'upsert') {
    const byId = new Map<number, FoodEntry>()
    for (const r of next) if (typeof r.Id === 'number') byId.set(r.Id, r)
    // An edit that re-times a meal moves it between days, so the day it
    // *left* changed too — collect the pre-edit rows before overwriting.
    const previous = options.rows
      .map((r) => (typeof r.Id === 'number' ? byId.get(r.Id) : undefined))
      .filter((r): r is FoodEntry => !!r)
    for (const r of options.rows) if (typeof r.Id === 'number') byId.set(r.Id, r)
    next = Array.from(byId.values())
    changedDays = quiet ? [] : daysOf([...options.rows, ...previous])
  } else if (options.kind === 'remove') {
    const ids = new Set(options.ids)
    // Read the doomed rows' dates before they leave the cache — afterwards
    // there is no record of which days lost an entry.
    changedDays = daysOf(next.filter((r) => typeof r.Id === 'number' && ids.has(r.Id)))
    next = next.filter((r) => typeof r.Id !== 'number' || !ids.has(r.Id))
  }
  writeEntryCache(next, cur.from, cur.to, [...changedDays, ...extraDays])
}

/**
 * Pull every FoodEntry row out of a tool result and feed the cache
 * accordingly. Called from the chat side after each successful
 * tool result (devnote #106). Each tool type maps to one merge
 * shape.
 */
export function seedCacheFromToolResult(toolName: string, result: ToolResult): void {
  if (!result.ok) return
  try {
    switch (toolName) {
      case 'save_food_entry':
      case 'log_saved_meal':
      case 'update_food_entry': {
        // `before` matters for an update that re-times the meal: the day it
        // moved off changed too, and only the snapshot knows which day that was.
        if (result.entry) {
          mergeIntoCache({
            kind: 'upsert',
            rows: [result.entry],
            alsoChanged: result.before ? [result.before] : undefined,
          })
        }
        break
      }
      case 'save_food_entries':
      case 'update_food_entries': {
        if (Array.isArray(result.entries) && result.entries.length > 0) {
          mergeIntoCache({
            kind: 'upsert',
            rows: result.entries,
            alsoChanged: result.before_entries ?? undefined,
          })
        }
        break
      }
      case 'delete_food_entry': {
        if (result.before && typeof result.before.Id === 'number') {
          mergeIntoCache({ kind: 'remove', ids: [result.before.Id], alsoChanged: [result.before] })
        }
        break
      }
      case 'delete_food_entries': {
        const removed = (result.before_many ?? []).filter((r) => typeof r.Id === 'number')
        const ids = removed.map((r) => r.Id as number)
        if (ids.length > 0) mergeIntoCache({ kind: 'remove', ids, alsoChanged: removed })
        break
      }
      case 'list_entries': {
        // list_entries returns the full set for a range — overwrite
        // ONLY when the listed range plausibly contains "today".
        // Otherwise merge so a "what did I eat last Friday" call
        // doesn't wipe the today cache.
        const rows = result.entries ?? []
        if (rows.length > 0) {
          // A read, not a write — `quiet` keeps it from looking like a change
          // to the Apple Health sync.
          mergeIntoCache({ kind: 'upsert', rows, quiet: true })
        }
        break
      }
      default:
        // No-op for non-food tools (devnote, saved-meal templates,
        // list_saved_meals).
        break
    }
  } catch {
    // Cache writes are best-effort.
  }
}
