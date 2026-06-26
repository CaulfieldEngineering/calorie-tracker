/**
 * Anthropic prompt-caching marker (#190). For Anthropic models via
 * OpenRouter, attaching `cache_control: { type: 'ephemeral' }` to a
 * text block (or to the last tool) caches all content up to and
 * including that marker for ~5 min. Subsequent calls within the
 * window pay ~0.1× the input rate on cached tokens.
 *
 * Cache breakpoints are limited to 4 per request (Anthropic API
 * limit); we use 2: end of BASE_SYSTEM, end of TOOLS array.
 */
export interface CacheControl {
  type: 'ephemeral'
  /**
   * Cache lifetime. Anthropic default is '5m'; '1h' survives the
   * minutes-to-an-hour gaps between this single user's messages so the
   * ~15K-token static prefix is served from cache (~0.1x) instead of
   * re-written at full price on every cold session-opening message
   * (token-cost-audit). On OpenRouter+Anthropic the cache WRITE is
   * billed identically for both TTLs, so '1h' is at worst cost-neutral
   * and strictly cheaper whenever a follow-up lands within the hour.
   */
  ttl?: '5m' | '1h'
}

export interface ORMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content:
    | string
    | null
    | Array<
        | { type: 'text'; text: string; cache_control?: CacheControl }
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
  // #190 — request the streaming usage chunk. With this flag the
  // stream sends a final chunk (before [DONE]) carrying the
  // request's input/output/cached token counts.
  stream_options?: { include_usage?: boolean }
}

/**
 * Usage block returned by OpenRouter on both streaming + non-streaming
 * paths. For Anthropic prompt-caching (#190), `prompt_tokens_details`
 * carries cached-read counts and `cache_creation_input_tokens` carries
 * the one-time cost of seeding the cache. OpenRouter passes through
 * both Anthropic-native and OpenAI-style usage fields, so we expose
 * the union.
 */
export interface ORUsage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  prompt_tokens_details?: {
    cached_tokens?: number
  }
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
}

export interface ORChatResponse {
  id: string
  model: string
  choices: Array<{
    index: number
    message: ORMessage
    finish_reason: string
  }>
  usage?: ORUsage
}

export async function callOpenRouter(req: ORChatRequest): Promise<ORChatResponse> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) throw new Error('OPENROUTER_API_KEY not configured')

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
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

/**
 * One chunk yielded by the streaming variant. OpenRouter mirrors
 * the OpenAI chat-completions stream format: each chunk carries a
 * `delta` with partial content and/or partial tool_calls.
 *
 * Tool-call deltas come in pieces:
 *   - The first delta for a given tool-call index includes the
 *     full `id` + `function.name`.
 *   - Subsequent deltas at the same index append `function.arguments`
 *     fragments.
 *
 * Callers must accumulate by `index` to reconstruct the final tool
 * call object.
 */
export interface ORStreamDelta {
  content?: string | null
  tool_calls?: Array<{
    index: number
    id?: string
    type?: 'function'
    function?: {
      name?: string
      arguments?: string
    }
  }>
}

export interface ORStreamChunk {
  // #190 — the final stream chunk (sent before [DONE] when
  // stream_options.include_usage is true) carries `usage` instead of
  // (or alongside) a delta. choices may be an empty array on the
  // usage-only chunk.
  choices: Array<{
    index: number
    delta: ORStreamDelta
    finish_reason: string | null
  }>
  usage?: ORUsage
}

/**
 * Streaming variant of callOpenRouter (devnote #113). Returns an
 * async iterable of decoded SSE chunks so the caller can render
 * tokens progressively. Use Symbol.asyncIterator semantics so a
 * `for await` loop reads chunks as they arrive.
 *
 * The OpenAI stream format ends with a literal `[DONE]` payload —
 * we filter that and terminate the iterator cleanly.
 */
export async function callOpenRouterStream(
  req: ORChatRequest,
  options: { signal?: AbortSignal } = {},
): Promise<AsyncIterable<ORStreamChunk>> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) throw new Error('OPENROUTER_API_KEY not configured')

  // signal (#134) — when the chat handler's soft watchdog fires, it
  // aborts this fetch so the underlying socket is released and the
  // for-await loop on the caller side throws (caught + reported via
  // the modelError fallback path) instead of hanging until Vercel
  // hard-kills the function.
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'X-Title': 'Calorie Tracker',
    },
    body: JSON.stringify({ ...req, stream: true }),
    signal: options.signal,
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`OpenRouter ${res.status}: ${text}`)
  }
  if (!res.body) {
    throw new Error('OpenRouter stream: no response body')
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  return {
    [Symbol.asyncIterator](): AsyncIterator<ORStreamChunk> {
      return {
        async next(): Promise<IteratorResult<ORStreamChunk>> {
          while (true) {
            // Flush any complete events from the buffer first.
            let idx = buffer.indexOf('\n')
            while (idx >= 0) {
              const line = buffer.slice(0, idx).trim()
              buffer = buffer.slice(idx + 1)
              if (line.startsWith('data: ')) {
                const payload = line.slice(6)
                if (payload === '[DONE]') {
                  return { value: undefined as unknown as ORStreamChunk, done: true }
                }
                try {
                  const chunk = JSON.parse(payload) as ORStreamChunk
                  return { value: chunk, done: false }
                } catch {
                  // Malformed line — skip and keep scanning.
                }
              }
              idx = buffer.indexOf('\n')
            }
            // Need more bytes.
            const { value, done } = await reader.read()
            if (done) {
              if (buffer.trim()) {
                // Trailing partial event — try one last parse.
                const line = buffer.trim()
                buffer = ''
                if (line.startsWith('data: ') && line.slice(6) !== '[DONE]') {
                  try {
                    const chunk = JSON.parse(line.slice(6)) as ORStreamChunk
                    return { value: chunk, done: false }
                  } catch {
                    /* drop */
                  }
                }
              }
              return { value: undefined as unknown as ORStreamChunk, done: true }
            }
            buffer += decoder.decode(value, { stream: true })
          }
        },
      }
    },
  }
}
