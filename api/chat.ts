import type { VercelRequest, VercelResponse } from '@vercel/node'
import { callOpenRouter, type ORMessage } from './_lib/openrouter.js'
import { listRecords, tableIds } from './_lib/nocodb.js'
import { TOOLS, executeTool, formatEntryLine } from './_lib/tools.js'

const MAX_TOOL_ROUNDS = 5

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

Defaults:
- If the user does not specify a time, use the current local time given below.
- If the user does not specify a meal, infer from the time of day:
  4am-10:30am = Breakfast, 10:30am-2pm = Lunch, 5pm-9pm = Dinner, otherwise Snack (or Drink for liquids).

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

function buildSystemPrompt(todayContext: string, nowText: string): string {
  return `${BASE_SYSTEM}\n\nCurrent local time for the user: ${nowText}\n\n${todayContext}`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  try {
    const body = req.body as {
      messages: ORMessage[]
      model?: string
      clientNow?: string
    }
    if (!body?.messages?.length) {
      res.status(400).json({ error: 'messages required' })
      return
    }

    const model =
      (typeof body.model === 'string' && body.model.trim()) ||
      'anthropic/claude-sonnet-4.6'

    const todayContext = await fetchTodayContext(body.clientNow)
    const { nowText } = inferTodayBounds(body.clientNow)
    const systemPrompt = buildSystemPrompt(todayContext, nowText)

    const conversation: ORMessage[] = [
      { role: 'system', content: systemPrompt },
      ...body.messages,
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

      if (!choice.message.tool_calls?.length) {
        break
      }

      for (const tc of choice.message.tool_calls) {
        const toolResult = await executeTool(tc.function.name, tc.function.arguments)
        const toolMsg: ORMessage = {
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(toolResult),
        }
        conversation.push(toolMsg)
        newMessages.push(toolMsg)
      }
    }

    res.status(200).json({ newMessages })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
