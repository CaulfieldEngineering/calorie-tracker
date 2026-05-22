import type { ChatHistoryRow, FoodEntry, ToolResult } from './types'

/**
 * Last-resort Diary reconstruction (devnote #106).
 *
 * When Diary's listEntries fetch fails AND the localStorage cache
 * is empty (or empty for the relevant date range), this walks the
 * chat-history rows we DO have and reconstructs a partial diary
 * from successful tool_result payloads. Every save_food_entry /
 * update_food_entry / log_saved_meal that ran in the chat has the
 * resulting row embedded in its tool_result content, so we can
 * rebuild a reasonable approximation of the diary state without
 * touching the FoodEntries table.
 *
 * The result is "partial" by definition — entries logged outside
 * the chat (Diary swipe-deletes, direct NocoDB edits) aren't
 * reflected. Callers should label it as such in the UI.
 */
export interface ReconstructResult {
  entries: FoodEntry[]
  /** Approximate timestamp of the most recent reconstructed event. */
  newestEventAt: number | null
}

interface ParsedToolCall {
  id: string
  function: { name: string; arguments: string }
}

export function reconstructDiaryFromChatHistory(
  rows: ChatHistoryRow[],
  rangeFrom: string,
  rangeTo: string,
): ReconstructResult {
  // First pass: map each assistant row's tool_call id → name so we
  // can identify what each tool_result row was.
  const toolNamesById = new Map<string, string>()
  for (const r of rows) {
    if (r.Role !== 'assistant' || !r.ToolCalls) continue
    try {
      const parsed = JSON.parse(r.ToolCalls) as unknown
      if (!Array.isArray(parsed)) continue
      for (const c of parsed as ParsedToolCall[]) {
        if (c && typeof c.id === 'string') {
          toolNamesById.set(c.id, c.function.name)
        }
      }
    } catch {
      /* skip malformed row */
    }
  }

  const entriesById = new Map<number, FoodEntry>()
  let newestEventAt: number | null = null

  // Second pass: walk tool rows chronologically (rows are sorted
  // -CreatedAt at the source so we'd want to iterate reversed; but
  // we want LATEST to win on conflicts, so walking newest-last is
  // correct — keep the natural order if it's oldest-first).
  // Rows are unordered from the API in practice. Sort by Id (which
  // is monotonic per row creation).
  const sorted = [...rows].sort((a, b) => (a.Id ?? 0) - (b.Id ?? 0))

  for (const r of sorted) {
    if (r.Role !== 'tool' || !r.ToolCallId) continue
    const toolName = toolNamesById.get(r.ToolCallId)
    if (!toolName) continue
    if (!r.Content || typeof r.Content !== 'string') continue
    let payload: ToolResult
    try {
      payload = JSON.parse(r.Content) as ToolResult
    } catch {
      continue
    }
    if (!payload.ok) continue

    // Extract entries from each successful tool's payload shape.
    const upserts: FoodEntry[] = []
    let removeIds: number[] = []

    switch (toolName) {
      case 'save_food_entry':
      case 'log_saved_meal':
      case 'update_food_entry':
        if (payload.entry) upserts.push(payload.entry)
        break
      case 'save_food_entries':
      case 'update_food_entries':
      case 'list_entries':
        if (Array.isArray(payload.entries)) upserts.push(...payload.entries)
        break
      case 'delete_food_entry':
        if (payload.before && typeof payload.before.Id === 'number') {
          removeIds = [payload.before.Id]
        }
        break
      case 'delete_food_entries':
        removeIds = (payload.before_many ?? [])
          .map((row) => row.Id)
          .filter((id): id is number => typeof id === 'number')
        break
      default:
        continue
    }

    for (const e of upserts) {
      if (typeof e.Id === 'number') entriesById.set(e.Id, e)
    }
    for (const id of removeIds) entriesById.delete(id)

    if (typeof r.CreatedAt === 'string') {
      const ts = new Date(r.CreatedAt).getTime()
      if (Number.isFinite(ts) && (newestEventAt == null || ts > newestEventAt)) {
        newestEventAt = ts
      }
    }
  }

  // Filter to the requested date range by DateTime.
  const inRange: FoodEntry[] = []
  for (const e of entriesById.values()) {
    const dt = typeof e.DateTime === 'string' ? e.DateTime.slice(0, 10) : ''
    if (rangeFrom && dt < rangeFrom) continue
    if (rangeTo && dt > rangeTo) continue
    inRange.push(e)
  }
  inRange.sort((a, b) => String(b.DateTime ?? '').localeCompare(String(a.DateTime ?? '')))

  return { entries: inRange, newestEventAt }
}
