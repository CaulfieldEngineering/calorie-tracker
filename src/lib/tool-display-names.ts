/**
 * Human-readable, present-tense status text for the in-flight tool
 * indicator (devnote #96).
 *
 * The chat composer's pending state used to show a flat "Thinking…"
 * for the entire 10-30s of an AI turn. With multiple tool rounds the
 * user couldn't tell whether the AI was logging a burrito, reading
 * yesterday's diary, deleting some entries, or stuck. This module
 * maps a tool name + parsed args to a short status string the UI
 * surfaces in place of "Thinking…" while that tool is executing.
 *
 * Single source of truth — every tool defined in api/_lib/tools.ts
 * should have a case here. Falls back to a humanised tool name for
 * anything not explicitly mapped so a future tool added on the
 * server doesn't show as blank.
 */

export function getToolDisplayName(toolName: string, rawArgs: unknown): string {
  const args = parseArgs(rawArgs)

  switch (toolName) {
    case 'save_food_entry':
      return `Logging ${stringOr(args.title, 'entry')}`

    case 'save_food_entries': {
      const entries = arrayOr(args.entries)
      if (entries.length === 1) {
        const first = entries[0] as Record<string, unknown>
        return `Logging ${stringOr(first?.title, 'entry')}`
      }
      return `Logging ${entries.length} entries`
    }

    case 'update_food_entry': {
      const id = numberOr(args.entry_id, null)
      return id != null ? `Updating entry #${id}` : 'Updating entry'
    }

    case 'update_food_entries': {
      const entries = arrayOr(args.entries)
      return `Updating ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`
    }

    case 'delete_food_entry': {
      const id = numberOr(args.entry_id, null)
      return id != null ? `Deleting entry #${id}` : 'Deleting entry'
    }

    case 'delete_food_entries': {
      const ids = arrayOr(args.entry_ids)
      return `Deleting ${ids.length} ${ids.length === 1 ? 'entry' : 'entries'}`
    }

    case 'list_entries':
      return `Reading ${describeDateRange(args)}`

    case 'log_devnote':
      return `Logging dev note: ${stringOr(args.title, 'note')}`

    case 'web_search': {
      const q = stringOr(args.query, '')
      return q ? `Searching the web for "${q}"` : 'Searching the web'
    }

    case 'list_saved_meals': {
      const query = stringOr(args.query, '')
      return query ? `Searching saved meals: "${query}"` : 'Reading saved meals'
    }

    case 'save_meal':
      return `Saving meal: ${stringOr(args.title, 'meal')}`

    case 'log_saved_meal': {
      const id = numberOr(args.meal_id, null)
      const modifier = stringOr(args.modifier, '')
      if (id != null && modifier) return `Logging saved meal #${id} (${modifier})`
      if (id != null) return `Logging saved meal #${id}`
      return 'Logging saved meal'
    }

    default:
      // Future-proofing — turn save_thing_x into "Save thing x".
      return capitalise(toolName.replace(/_/g, ' '))
  }
}

/**
 * Convert a list_entries date range into a short phrase.
 * Today / Yesterday / This week / Specific dates.
 */
function describeDateRange(args: Record<string, unknown>): string {
  const from = stringOr(args.from, '')
  const to = stringOr(args.to, '')
  if (!from && !to) return 'the diary'

  // Use the server's clientNow when set on the call; falling back to
  // browser-local "today" is fine for display purposes — we only use
  // this to label the status string, not to filter data.
  const today = isoLocalDate(new Date())
  const yesterday = isoLocalDate(new Date(Date.now() - 86_400_000))

  if (from === today && to === today) return "today's diary"
  if (from === yesterday && to === yesterday) return "yesterday's diary"
  if (from === to && from) return `${from}'s diary`

  // Week-ish range (7 days back ending today)
  const sevenAgo = isoLocalDate(new Date(Date.now() - 7 * 86_400_000))
  if (from === sevenAgo && to === today) return 'the last week'

  return `${from} → ${to}`
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // ignore
    }
  }
  return {}
}

function stringOr(v: unknown, fallback: string): string {
  return typeof v === 'string' && v.length > 0 ? v : fallback
}

function numberOr(v: unknown, fallback: number | null): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function arrayOr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function capitalise(s: string): string {
  if (!s) return s
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function isoLocalDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}
