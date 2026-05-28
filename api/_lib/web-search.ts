/**
 * Web search via Tavily (devnote #116).
 *
 * Tavily is purpose-built for LLM agents: it returns clean
 * title/url/snippet triples plus an optional AI-summarised
 * answer. Free tier: 1,000 searches/month, plenty for one user
 * looking up restaurant menus + packaged-food nutrition.
 *
 * Joe must add TAVILY_API_KEY to .env.local + Vercel env vars.
 * If the key is missing, callers get a clean "not configured"
 * error that the chat handler maps to a friendly hint so the
 * AI can adapt ("I'd look that up but search isn't configured —
 * here's my best estimate from training data").
 */

export interface TavilyResult {
  title: string
  url: string
  content: string
  score?: number
}

export interface TavilySearchResponse {
  query: string
  answer?: string
  results: TavilyResult[]
}

export function isWebSearchConfigured(): boolean {
  return !!process.env.TAVILY_API_KEY
}

/**
 * Perform a web search. Caps `max_results` at 5 to keep the
 * tool result small for the AI's context window, and clips
 * each snippet to 500 chars so a single search doesn't blow
 * the conversation context.
 */
export async function tavilySearch(
  query: string,
  options: { maxResults?: number } = {},
): Promise<TavilySearchResponse> {
  const key = process.env.TAVILY_API_KEY
  if (!key) {
    throw new Error(
      'Web search is not configured (TAVILY_API_KEY missing). Estimate from training data and tell the user.',
    )
  }
  const maxResults = Math.min(Math.max(options.maxResults ?? 5, 1), 5)

  // 15s timeout — Tavily's normal response is <2s; a hang means
  // we don't want to burn the chat function's 60s budget on it.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        api_key: key,
        query,
        max_results: maxResults,
        include_answer: true,
        // search_depth 'basic' is the cheapest tier and works for
        // nutrition lookups. 'advanced' would burn more credits.
        search_depth: 'basic',
      }),
      signal: controller.signal,
    })
    if (!res.ok) {
      throw new Error(`Tavily ${res.status}: ${(await res.text()).slice(0, 200)}`)
    }
    const json = (await res.json()) as TavilySearchResponse
    // Clip snippets to 500 chars each so a 5-result search adds
    // at most ~3 KB to the AI's context.
    const trimmed: TavilySearchResponse = {
      query: json.query ?? query,
      ...(json.answer ? { answer: clip(json.answer, 800) } : {}),
      results: (json.results ?? []).slice(0, maxResults).map((r) => ({
        title: clip(r.title ?? '', 120),
        url: r.url ?? '',
        content: clip(r.content ?? '', 500),
        ...(typeof r.score === 'number' ? { score: r.score } : {}),
      })),
    }
    return trimmed
  } finally {
    clearTimeout(timer)
  }
}

function clip(s: string, max: number): string {
  if (s.length <= max) return s
  return s.slice(0, max - 1) + '…'
}
