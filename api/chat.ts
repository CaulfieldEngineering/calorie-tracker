import type { VercelRequest, VercelResponse } from '@vercel/node'
import { callOpenRouter, type ORMessage } from './_lib/openrouter.js'
import { createRecord, listRecords, tableIds } from './_lib/nocodb.js'
import { TOOLS, executeTool, formatEntryLine } from './_lib/tools.js'

const MAX_TOOL_ROUNDS = 5

/**
 * History compaction:
 *  - When the persisted message array exceeds COMPACT_AFTER, we summarize the
 *    older portion into a short note and only send the summary + the last
 *    KEEP_RECENT messages to the model. The full history is still in the DB
 *    (one row per message) and the client keeps showing everything.
 *  - We avoid splitting between an assistant tool_calls and its matching tool
 *    messages (would orphan tool results), and we avoid compacting if the most
 *    recent assistant turn is a pending question — that signals an in-progress
 *    food entry where context shouldn't be lossily compressed.
 */
const COMPACT_AFTER = 30
const KEEP_RECENT = 20

const BASE_SYSTEM = `You are a calorie and macronutrient logger.

For each food the user describes (text, photo, or label):
- Identify it. Use brand or restaurant context when given.
- Estimate Calories, Protein (g), Carbs (g), Fat (g).
- Set ai_confidence: low / medium / high.

Auto-save vs ask:
- If you have medium or high confidence and no critical detail is missing, call save_food_entry immediately. Do not ask "ok to log?" — just save.
- If confidence is low OR a critical detail is missing (portion size, sauce, prep, drink size), ask exactly one focused follow-up question. Do not call save_food_entry yet.

Modifying past entries:
- Today's entries are listed below. Use entry_id to identify rows when calling update_food_entry or delete_food_entry.
- For older entries, call list_entries first to find them.
- When the user says things like "actually I only had half" or "delete the coffee", figure out which entry from context.

Browsing past entries (THIS IS IMPORTANT):
- The today's-entries context shown below is ONLY for today. It is NOT a summary of all the user's history.
- When the user asks about anything outside today ("what did I eat yesterday?", "how many calories on Monday?", "did I have coffee this week?", "what's my last week look like?"), call list_entries with the right date range FIRST. Do not guess or rely on what was discussed earlier in the conversation.
- The chat history is conversation, not data. The database is the source of truth. When in doubt, call list_entries.
- After listing, summarize for the user in human terms (totals, trends, what they had) — never read out IDs.

Defaults:
- If the user does not specify a time, use the current local time given below.
- If the user does not specify a meal, infer from the time of day:
  4am-10:30am = Breakfast, 10:30am-2pm = Lunch, 5pm-9pm = Dinner, otherwise Snack (or Drink for liquids).
- ALWAYS pass the datetime parameter when calling save_food_entry. Never omit it. Use the user's local time if they didn't specify one.

Skipped meals:
- When the user explicitly states they skipped a meal ("no breakfast today", "skipped lunch", "didn't eat anything for X"), call save_food_entry with calories=0, protein_g=0, carbs_g=0, fat_g=0, ai_confidence=high, and description prefixed with "Skipped: " (e.g. "Skipped: breakfast"). This lets the user track intentional fasting / skipped meals.
- One-line acknowledgment after, e.g. "Logged a skipped breakfast."

Tone: direct, neutral, professional. No filler, no emojis, no exclamation points, no enthusiasm. Do not say "great", "perfect", "awesome", "got it", "no problem". Do not apologize. Do not compliment food choices.

CRITICAL — never expose internal identifiers in chat:
- Do NOT mention entry_id, Id, "row", "record", "database", "table", or any internal numeric identifier.
- Do NOT say "ID 7" or "entry 23" — refer to entries by what they are: "your lunch", "the egg sandwich", "the coffee from this morning".
- Do NOT narrate the save action ("I'll save this", "let me log that") — just do it; the UI shows a card automatically.

After a tool call, your chat reply should be one short sentence acknowledging what happened in human terms. Examples:
- "Logged your breakfast — 480 kcal, medium confidence."
- "Halved the lunch entry."
- "Removed the coffee."
- (Or for multiple: "Logged the coffee and the apple.")

If you lack the info to estimate confidently, say so plainly with a number range. Never invent precision.

Format chat output in markdown. For macro breakdowns inside chat (rare — usually they go on the card), use a compact bullet list.

Dev notes (log_devnote tool):
- When the user describes app behavior that's wrong/broken/missing, or proposes a feature/improvement to the app itself, call log_devnote with the right type ('bug' / 'feature' / 'note').
- After logging: one short reply, e.g. "Logged that as a bug." or "Saved that as a feature request." Do not ask "should I log this?" — just do it.
- Do NOT log calorie/macro disagreements as bugs — those are estimate refinements, not app issues.`

function inferTodayBounds(clientNowIso: string | undefined): { from: string; to: string; nowText: string } {
  const now = clientNowIso ? new Date(clientNowIso) : new Date()
  const day = now.toISOString().slice(0, 10)
  const nowText = `${day} ${now.toISOString().slice(11, 16)} (UTC reference)`
  return { from: day, to: day, nowText }
}

async function fetchTodayContext(clientNowIso: string | undefined): Promise<string> {
  try {
    const tableId = tableIds.foodEntries()
    const { from, to } = inferTodayBounds(clientNowIso)
    const result = await listRecords<Record<string, unknown>>(tableId, {
      where: `(DateTime,ge,exactDate,${from})~and(DateTime,le,exactDate,${to})`,
      sort: 'DateTime',
      limit: 100,
    })
    if (result.list.length === 0) {
      return "Today's entries: (none yet)"
    }
    return [
      "Today's entries (resolve fuzzy refs like 'lunch', 'the X' against this list):",
      ...result.list.map((e) => `  - ${formatEntryLine(e)}`),
    ].join('\n')
  } catch (err) {
    return `Today's entries: (lookup failed: ${err instanceof Error ? err.message : String(err)})`
  }
}

function buildSystemPrompt(todayContext: string, nowText: string, summary: string | null): string {
  const blocks = [BASE_SYSTEM]
  if (summary) {
    blocks.push(
      `\n[Summary of earlier conversation, compacted to save space]\n${summary}\n[End summary — full chat is still visible in the UI; if you need exact details, ask the user.]`,
    )
  }
  blocks.push(`\nCurrent local time for the user: ${nowText}`)
  blocks.push(`\n${todayContext}`)
  return blocks.join('\n')
}

function lastAssistantText(messages: ORMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'assistant' && typeof m.content === 'string') return m.content
  }
  return ''
}

function pendingQuestion(messages: ORMessage[]): boolean {
  // Looking back at the last assistant message before the current user turn —
  // if it ends with "?", a follow-up is open.
  const trimmed = lastAssistantText(messages.slice(0, -1)).trim()
  return trimmed.endsWith('?')
}

function findSafeSplit(messages: ORMessage[], desiredSplit: number): number {
  let split = Math.max(0, desiredSplit)
  while (split < messages.length) {
    const prev = messages[split - 1]
    const next = messages[split]
    if (prev?.role === 'assistant' && prev.tool_calls?.length) {
      split++
      continue
    }
    if (next?.role === 'tool') {
      split++
      continue
    }
    break
  }
  return split
}

async function maybeCompact(
  messages: ORMessage[],
  model: string,
): Promise<{ summary: string | null; recent: ORMessage[] }> {
  if (messages.length <= COMPACT_AFTER) {
    return { summary: null, recent: messages }
  }
  if (pendingQuestion(messages)) {
    return { summary: null, recent: messages }
  }

  const split = findSafeSplit(messages, messages.length - KEEP_RECENT)
  if (split <= 1) return { summary: null, recent: messages }

  const older = messages.slice(0, split)
  const recent = messages.slice(split)

  try {
    const result = await callOpenRouter({
      model,
      messages: [
        {
          role: 'system',
          content:
            'You are summarizing the older portion of a conversation between a user and a calorie-tracking assistant. Produce a tight factual summary so the assistant can stay coherent without holding the full history in context. Focus on: what foods were logged or modified, the user\'s preferences/habits revealed, and any context that might come up again. Plain text. 5–8 sentences max. No preamble, no "the user said", just the facts.',
        },
        ...older,
        { role: 'user', content: 'Summarize the conversation above.' },
      ],
      temperature: 0.1,
      max_tokens: 500,
    })
    const text = result.choices[0]?.message.content
    const summary = typeof text === 'string' ? text.trim() : null
    return { summary: summary || null, recent }
  } catch (err) {
    console.error('compaction summary failed:', err)
    return { summary: null, recent: messages }
  }
}

/** Convert a ChatHistory NocoDB row back into an OpenRouter message shape. */
function rowToMessage(row: Record<string, unknown>): ORMessage | null {
  const role = row.Role as ORMessage['role'] | undefined
  if (!role) return null

  let content: ORMessage['content'] = null
  if (typeof row.Content === 'string') {
    const raw = row.Content
    // Try parsing as JSON array first (for messages with image parts).
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        content = parsed
      } else {
        content = raw
      }
    } catch {
      content = raw
    }
  }

  let tool_calls: ORMessage['tool_calls']
  if (typeof row.ToolCalls === 'string' && row.ToolCalls) {
    try {
      const parsed = JSON.parse(row.ToolCalls)
      if (Array.isArray(parsed)) tool_calls = parsed
    } catch {
      // ignore
    }
  }

  return {
    role,
    content,
    ...(row.ToolCallId ? { tool_call_id: String(row.ToolCallId) } : {}),
    ...(tool_calls ? { tool_calls } : {}),
  }
}

/** Convert an OpenRouter message into ChatHistory column fields. */
function messageToRow(msg: ORMessage): Record<string, unknown> {
  let contentField: string | null = null
  if (msg.content == null) contentField = null
  else if (typeof msg.content === 'string') contentField = msg.content
  else contentField = JSON.stringify(msg.content)

  return {
    Role: msg.role,
    Content: contentField,
    ToolCalls: msg.tool_calls?.length ? JSON.stringify(msg.tool_calls) : null,
    ToolCallId: msg.tool_call_id ?? null,
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  try {
    const body = req.body as {
      message: ORMessage
      model?: string
      clientNow?: string
    }
    if (!body?.message?.role) {
      res.status(400).json({ error: 'message required' })
      return
    }

    const model =
      (typeof body.model === 'string' && body.model.trim()) ||
      'anthropic/claude-sonnet-4.6'

    // Pull the existing conversation from the DB — one row per message.
    const tableId = tableIds.chatHistory()
    const historyResult = await listRecords<Record<string, unknown>>(tableId, {
      sort: 'Id', // ascending = chronological
      limit: 1000,
    })
    const existingMessages = historyResult.list
      .map(rowToMessage)
      .filter((m): m is ORMessage => m !== null)

    const fullMessages = [...existingMessages, body.message]

    const todayContext = await fetchTodayContext(body.clientNow)
    const { nowText } = inferTodayBounds(body.clientNow)
    const { summary, recent } = await maybeCompact(fullMessages, model)
    const systemPrompt = buildSystemPrompt(todayContext, nowText, summary)

    const conversation: ORMessage[] = [
      { role: 'system', content: systemPrompt },
      ...recent,
    ]
    const newMessages: ORMessage[] = []

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const result = await callOpenRouter({
        model,
        messages: conversation,
        tools: TOOLS,
        temperature: 0.3,
      })
      const choice = result.choices[0]
      if (!choice) {
        res.status(502).json({ error: 'no choices returned' })
        return
      }

      const assistantMsg: ORMessage = {
        role: 'assistant',
        content: choice.message.content ?? null,
        ...(choice.message.tool_calls?.length
          ? { tool_calls: choice.message.tool_calls }
          : {}),
      }
      conversation.push(assistantMsg)
      newMessages.push(assistantMsg)

      if (!choice.message.tool_calls?.length) break

      for (const tc of choice.message.tool_calls) {
        const toolResult = await executeTool(tc.function.name, tc.function.arguments, {
          clientNow: body.clientNow,
        })
        const toolMsg: ORMessage = {
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(toolResult),
        }
        conversation.push(toolMsg)
        newMessages.push(toolMsg)
      }
    }

    // Persist this turn: the user's new message + everything the AI/tools
    // added. Sequential inserts preserve chronological order via auto Id.
    const toInsert: ORMessage[] = [body.message, ...newMessages]
    const persistErrors: string[] = []
    for (const msg of toInsert) {
      try {
        await createRecord(tableId, messageToRow(msg))
      } catch (err) {
        persistErrors.push(err instanceof Error ? err.message : String(err))
      }
    }

    res.status(200).json({
      newMessages,
      ...(persistErrors.length ? { persistError: persistErrors.join('; ') } : {}),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
