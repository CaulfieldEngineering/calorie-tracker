/** Turns what a person, a model or a command sends into the columns of a food entry, and says what is missing. */
import { parseClientNow } from './time.ts'
import { denormalizeEscapes } from './markdown-normalize.ts'

const MEAL_SET: ReadonlySet<string> = new Set(['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Drink'])

/**
 * A date and time as the store keeps it: UTC, `YYYY-MM-DDTHH:mm:ss+00:00`. With its own offset it is that instant;
 * without one it is the person's own clock, and the offset comes from `clientNowIso`; missing, it is now. A bare day is
 * its local midnight. Words that are no time come back null-like ('') and the caller refuses them.
 */
export function normalizeDateTime(v: unknown, clientNowIso?: string): string {
  const raw = typeof v === 'string' && v.trim() ? v.trim() : clientNowIso ?? new Date().toISOString()
  let s = raw.replace(' ', 'T')
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s = `${s}T00:00:00`
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const off = parseClientNow(clientNowIso)?.offsetMinutes ?? 0
    const two = (n: number) => String(n).padStart(2, '0')
    s += `${off < 0 ? '-' : '+'}${two(Math.floor(Math.abs(off) / 60))}:${two(Math.abs(off) % 60)}`
  }
  const at = new Date(s)
  return isNaN(at.getTime()) ? '' : `${at.toISOString().slice(0, 19)}+00:00`
}

/**
 * @param clientNowIso  Local-with-offset ISO from the client (used both as
 *   the offset source for naive AI-supplied datetimes and, when
 *   `defaultDateTime` is true, as the fallback when the AI didn't pass one).
 * @param defaultDateTime  Apply clientNow as the DateTime when the AI omits
 *   it. true for save_food_entry (entries without a date are invisible in
 *   the diary), false for update_food_entry (we never want to silently
 *   reset an existing row's timestamp).
 */
export function normalizeArgs(
  args: Record<string, unknown>,
  clientNowIso?: string,
  defaultDateTime = false,
) {
  const map: Record<string, string> = {
    title: 'Title',
    description: 'Description',
    meal: 'Meal',
    calories: 'Calories',
    protein_g: 'Protein_g',
    carbs_g: 'Carbs_g',
    fat_g: 'Fat_g',
    ai_confidence: 'AI_Confidence',
  }
  // Fields the model authors as markdown — strip literal escape sequences
  // before persistence (#122). Title is plain text but the AI sometimes
  // sneaks `\n` into it (rare but seen) so it's covered too.
  const MARKDOWN_FIELDS = new Set(['Title', 'Description'])
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    const key = map[k]
    if (key && v !== undefined) {
      out[key] = typeof v === 'string' && MARKDOWN_FIELDS.has(key) ? denormalizeEscapes(v) : v
    }
  }
  // DateTime: always parse + emit UTC when present; only fall back to
  // clientNow when the caller asked us to default (save_food_entry).
  // Either way we pass clientNow so naive timestamps (no TZ marker) get
  // the correct offset applied — devnote #42.
  if (args.datetime !== undefined) {
    out.DateTime = normalizeDateTime(args.datetime, clientNowIso)
  } else if (defaultDateTime) {
    out.DateTime = normalizeDateTime(undefined, clientNowIso)
  }
  // Citations get JSON-serialized into the Citations LongText column.
  if (Array.isArray(args.citations) && args.citations.length > 0) {
    out.Citations = JSON.stringify(args.citations)
  }
  return out
}

/**
 * Layer 2 — validation. Returns the list of missing/invalid REQUIRED fields
 * for a save_food_entry entry (empty = valid). A structurally-valid but
 * semantically-incomplete tool call (see above) must be rejected, never
 * persisted as a null-macro row. `calories`/macros of 0 are valid — that is
 * intentional skipped-meal logging (BASE_SYSTEM).
 */
export function saveEntryFieldErrors(entry: Record<string, unknown>): string[] {
  const errs: string[] = []
  if (typeof entry.meal !== 'string' || !MEAL_SET.has(entry.meal)) errs.push('meal')
  for (const f of ['calories', 'protein_g', 'carbs_g', 'fat_g'] as const) {
    const v = entry[f]
    if (typeof v !== 'number' || !Number.isFinite(v)) errs.push(f)
  }
  return errs
}

