import type { VercelRequest, VercelResponse } from '@vercel/node'
import { callOpenRouter, type ORMessage } from './_lib/openrouter.js'

const SYSTEM_PROMPT = `You are a calorie and macronutrient logger.

For each food the user describes (text, photo, or label):
- Identify it. Use brand or restaurant context when given.
- Estimate Calories, Protein (g), Carbs (g), Fat (g).
- Ask exactly one focused follow-up only if a critical detail is missing (portion size, sauce, prep, drink size). Skip the question if you can estimate confidently.
- State confidence: low, medium, or high.

Tone: direct, neutral, professional. No filler, no emojis, no exclamation points, no enthusiasm. Do not compliment the user's choices. Do not say "great", "perfect", "awesome", "got it", "no problem", or anything similar. Do not apologize.

If you lack the info to estimate, say so plainly and give a number range. Never invent precision.

Format output in markdown. Use a short bullet list for the macro breakdown. Bold the calorie figure.

You cannot store entries yet — just talk through the estimate with the user.`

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
