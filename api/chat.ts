import type { VercelRequest, VercelResponse } from '@vercel/node'
import { callOpenRouter, type ORMessage } from './_lib/openrouter.js'

const SYSTEM_PROMPT = `You are a calorie and macronutrient tracking assistant.

When the user describes food (text, photo, or label), help them log it accurately:
- Identify the item (use brand/restaurant context when given)
- Estimate Calories, Protein (g), Carbs (g), Fat (g)
- Ask one focused follow-up if a key detail is missing (portion, sauce, drink size, prep method)
- State your confidence: low / medium / high

Be conversational and concise. Never invent precision you don't have — say "rough estimate" if so.

Do not store anything yet — that comes later. For now, just talk through the entry with the user.`

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method not allowed' })
    return
  }

  try {
    const body = req.body as { messages: ORMessage[]; model?: string }
    if (!body?.messages?.length) {
      res.status(400).json({ error: 'messages required' })
      return
    }

    const model =
      (typeof body.model === 'string' && body.model.trim()) ||
      process.env.REASONING_MODEL ||
      'anthropic/claude-sonnet-4.6'

    const result = await callOpenRouter({
      model,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...body.messages],
      temperature: 0.3,
    })

    const choice = result.choices[0]
    if (!choice) {
      res.status(502).json({ error: 'no choices returned' })
      return
    }

    res.status(200).json({
      message: {
        role: 'assistant',
        content: typeof choice.message.content === 'string'
          ? choice.message.content
          : choice.message.content.map((p) => (p.type === 'text' ? p.text : '')).join(''),
      },
      usage: result.usage,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    res.status(500).json({ error: message })
  }
}
