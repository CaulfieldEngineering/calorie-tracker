export interface ORMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  >
  tool_call_id?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
}

export interface ORChatRequest {
  model: string
  messages: ORMessage[]
  tools?: unknown[]
  tool_choice?: 'auto' | 'none' | { type: 'function'; function: { name: string } }
  temperature?: number
  max_tokens?: number
  plugins?: Array<{ id: string; [k: string]: unknown }>
}

export interface ORChatResponse {
  id: string
  model: string
  choices: Array<{
    index: number
    message: ORMessage
    finish_reason: string
  }>
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
}

export async function callOpenRouter(req: ORChatRequest): Promise<ORChatResponse> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) throw new Error('OPENROUTER_API_KEY not configured')

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'HTTP-Referer': process.env.OPENROUTER_REFERER ?? 'https://calorie-tracker.local',
      'X-Title': 'Calorie Tracker',
    },
    body: JSON.stringify(req),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`OpenRouter ${res.status}: ${text}`)
  }
  return res.json() as Promise<ORChatResponse>
}
