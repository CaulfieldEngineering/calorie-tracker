import type { ChatHistoryRow } from './types'

/**
 * Derive the in-flight tool from a snapshot of ChatHistory rows
 * (devnote #96). "In flight" means: the latest assistant row carries
 * tool_calls, and at least one of those calls has no corresponding
 * tool-result row yet.
 *
 * The server now persists messages inline as the AI turn proceeds
 * (#96 server change in api/chat.ts), so polling /api/chathistory at
 * ~1Hz during `pending` reveals the live tool boundary. We don't try
 * to dedupe parallel calls — bulk tools serialise on the server, so
 * in practice there's at most one open tool at a time. If the AI
 * fires multiple non-bulk calls in parallel we just surface the
 * first un-resulted one.
 */
export interface InflightTool {
  name: string
  args: unknown
  toolCallId: string
}

interface ParsedToolCall {
  id: string
  function: { name: string; arguments: string }
}

export function findInflightTool(rows: ChatHistoryRow[]): InflightTool | null {
  if (rows.length === 0) return null

  // Collect every tool result we've seen — the absence of a tool's
  // id from this set is the "in flight" signal.
  const resultIds = new Set<string>()
  for (const r of rows) {
    if (r.Role === 'tool' && typeof r.ToolCallId === 'string' && r.ToolCallId) {
      resultIds.add(r.ToolCallId)
    }
  }

  // Walk backwards to the latest assistant row that carries tool_calls.
  // Earlier assistant rows aren't relevant — their tools have already
  // run by the time a later assistant row exists.
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    if (r.Role !== 'assistant' || !r.ToolCalls) continue

    let calls: ParsedToolCall[] | null = null
    try {
      const parsed = JSON.parse(r.ToolCalls) as unknown
      if (Array.isArray(parsed)) calls = parsed as ParsedToolCall[]
    } catch {
      // ignore — malformed row, treat as no tool calls
    }
    if (!calls || calls.length === 0) return null

    for (const c of calls) {
      if (!c || typeof c.id !== 'string') continue
      if (resultIds.has(c.id)) continue
      // Found the first un-resulted call — that's the live one.
      let args: unknown
      try {
        args = JSON.parse(c.function.arguments)
      } catch {
        args = c.function.arguments
      }
      return { name: c.function.name, args, toolCallId: c.id }
    }

    // Latest assistant row has tool_calls but all are resolved —
    // server is between iterations (calling AI for the next step).
    return null
  }

  return null
}
