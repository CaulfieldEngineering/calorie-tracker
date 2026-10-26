import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createRecord, getAuthHeadersFromRequest, tableIds } from './_lib/supabase.js'
import { requireAccess } from './_lib/access.js'

/**
 * POST /api/chat-event
 *
 * Insert a synthetic event into ChatHistory so a UI-driven action
 * (currently: a manual diary delete via swipe — devnote #66) renders
 * as a card in the chat panel exactly the way an AI-driven action
 * would.
 *
 * Why two rows: the chat UI renders an EventCard from an
 * `assistant` message with `tool_calls` paired with a `tool` message
 * carrying the matching `tool_call_id` and a JSON-serialized
 * ToolResult in `content`. To reuse the existing rendering code path
 * verbatim, we persist both rows here. No LLM call is made — this is
 * a pure database write. The next time the user sends a real chat
 * message, the deletion-queue mechanism (devnote #62) tells the AI
 * about the manual action through a [USER ACTION CONTEXT] block in
 * the system prompt; THAT is what informs reasoning, not these rows.
 *
 * The tool result carries `source: "manual"` so the AI (which does
 * see this content in conversation history) can tell which delete
 * events it was responsible for vs. ones the user did via the UI.
 *
 * Currently supports one event type. Adding more (e.g. a UI-driven
 * edit) is a matter of mirroring this branch with the appropriate
 * tool name and result shape.
 */

interface ManualDeleteBody {
  type: 'manual_delete'
  /** Snapshot of the deleted FoodEntry — exactly what NocoDB had on the row. */
  entry: Record<string, unknown>
}

type EventBody = ManualDeleteBody

function isFoodEntrySnapshot(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object') return false
  // The Diary client sends the whole FoodEntry object — Id is the only
  // field we strictly require so we have something to put in the
  // delete tool's arguments. Everything else is optional and surfaces
  // on the card if present.
  const id = (v as { Id?: unknown }).Id
  return typeof id === 'number' && Number.isFinite(id) && id > 0
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Every /api route requires a device key or the agent token (api/_lib/access.ts).
  if (!requireAccess(req, res)) return
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  const body = req.body as EventBody | undefined
  if (!body || body.type !== 'manual_delete') {
    res.status(400).json({ error: 'unsupported or missing event type' })
    return
  }
  if (!isFoodEntrySnapshot(body.entry)) {
    res.status(400).json({ error: 'entry snapshot with numeric Id required' })
    return
  }

  try {
    const tableId = tableIds.chatHistory()
    const auth = getAuthHeadersFromRequest(req)
    const entryId = Number(body.entry.Id)

    // Stable-ish unique id with a manual_ prefix so it's never confused
    // with a model-generated tool_call id (those are typically
    // `call_…`). Includes the entry id and a timestamp so that even if
    // the same row is somehow deleted twice the ids don't collide.
    const callId =
      `manual_${entryId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

    // The endpoint runs AFTER the client has already issued the
    // DELETE, so a re-fetch would always come back empty and just
    // burns a rate-limit slot. Trust the client snapshot — it's the
    // exact row the user was looking at, and EventCard's `deleted`
    // variant only reads title / meal / time / macros from it.
    const toolResult = {
      ok: true,
      action: 'deleted' as const,
      before: body.entry,
      source: 'manual' as const,
    }

    // Assistant row carrying the tool call. content=null because the
    // event is purely a tool action — the card renders from the
    // tool-result row below; no chat text accompanies it.
    const assistantToolCalls = [
      {
        id: callId,
        type: 'function' as const,
        function: {
          name: 'delete_food_entry',
          arguments: JSON.stringify({ entry_id: entryId }),
        },
      },
    ]

    await createRecord(tableId, {
      Role: 'assistant',
      Content: null,
      Attachments: null,
      ToolCalls: JSON.stringify(assistantToolCalls),
      ToolCallId: null,
    }, auth)

    await createRecord(tableId, {
      Role: 'tool',
      Content: JSON.stringify(toolResult),
      Attachments: null,
      ToolCalls: null,
      ToolCallId: callId,
    }, auth)

    res.status(200).json({ ok: true, callId })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
