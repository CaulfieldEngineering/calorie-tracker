import type { ChatHistoryRow, ChatMessage, DevNote, FoodEntry, Meal } from './types'

export interface ChatRequestMessage {
  role: ChatMessage['role']
  content: ChatMessage['content']
  tool_call_id?: string
  tool_calls?: ChatMessage['tool_calls']
}

export interface ChatRequest {
  /** The new user message being sent this turn. Server fetches the rest of the
   *  history from the database. */
  message: ChatRequestMessage
  model?: string
  clientNow?: string
}

export interface ChatResponse {
  newMessages: ChatRequestMessage[]
  /** When the server replaced inline data URLs with NocoDB-hosted URLs,
   *  the rewritten user message comes back here so the client can swap. */
  userMessage?: ChatRequestMessage
  /** Set when one or more inserts to the ChatHistory table failed. */
  persistError?: string
  /** Set when the model call itself failed. The user's message was still
   *  saved (server persists user input first), so the chat is preserved. */
  modelError?: string
}

/**
 * fetch wrapper with light retry for transient failures.
 *
 * Why retry: bug #25 ("Load failed" after many messages) is the Safari/iOS
 * generic message for any aborted fetch — most often a Vercel cold start, a
 * dropped connection during keyboard transitions, or a NocoDB hiccup. A
 * single quick retry hides the vast majority of these without changing the
 * UX. We only retry idempotent verbs (no method = GET) and 5xx responses.
 *
 * Errors are normalized to a stable "label (status): detail" shape so the UI
 * can render meaningful copy instead of the bare TypeError.
 */
const TRANSIENT_STATUS = new Set([0, 408, 425, 429, 500, 502, 503, 504])

function isTransientStatus(status: number): boolean {
  return TRANSIENT_STATUS.has(status)
}

function isIdempotent(method: string | undefined): boolean {
  if (!method) return true
  const m = method.toUpperCase()
  return m === 'GET' || m === 'HEAD'
}

async function request<T>(
  url: string,
  init: RequestInit = {},
  label = 'request',
): Promise<T> {
  const maxAttempts = isIdempotent(init.method) ? 2 : 1
  let lastErr: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init)
      if (!res.ok) {
        if (isTransientStatus(res.status) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250 * attempt))
          continue
        }
        const text = await res.text()
        let detail = text
        try {
          const j = JSON.parse(text) as { error?: string }
          if (j.error) detail = j.error
        } catch {
          // not JSON, keep raw text
        }
        throw new Error(`${label} (${res.status}): ${detail}`)
      }
      if (res.status === 204) return undefined as T
      return (await res.json()) as T
    } catch (err) {
      lastErr = err
      // Network-level fetch error (TypeError/AbortError). Retry once if idempotent.
      const isAbort = err instanceof DOMException && err.name === 'AbortError'
      if (isAbort) throw err
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 250 * attempt))
        continue
      }
      if (err instanceof Error) {
        // Normalise the bare "Load failed" / "Failed to fetch" message so
        // the UI can show the operation that failed, not a one-liner the
        // user can't act on.
        if (!err.message || /^(Load failed|Failed to fetch|NetworkError)/i.test(err.message)) {
          throw new Error(`${label}: network error — check your connection`, { cause: err })
        }
        throw err
      }
      throw new Error(`${label}: ${String(err)}`, { cause: err })
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${label}: unknown error`)
}

export async function postChat(body: ChatRequest): Promise<ChatResponse> {
  return request<ChatResponse>(
    '/api/chat',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    'chat',
  )
}

/** Fetch every chat message row in chronological order. */
export async function listChatMessages(): Promise<ChatHistoryRow[]> {
  const json = await request<{ list?: ChatHistoryRow[] }>(
    '/api/chathistory',
    {},
    'listChatMessages',
  )
  return json.list ?? []
}

export async function listEntries(params: { from?: string; to?: string }): Promise<FoodEntry[]> {
  const search = new URLSearchParams()
  if (params.from) search.set('from', params.from)
  if (params.to) search.set('to', params.to)
  const json = await request<{ list?: FoodEntry[] }>(
    `/api/nocodb/entries?${search}`,
    {},
    'listEntries',
  )
  return json.list ?? []
}

export async function createEntry(entry: Omit<FoodEntry, 'Id'>): Promise<FoodEntry> {
  return request<FoodEntry>(
    '/api/nocodb/entries',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(entry),
    },
    'createEntry',
  )
}

export async function updateEntry(id: number, patch: Partial<FoodEntry>): Promise<FoodEntry> {
  return request<FoodEntry>(
    `/api/nocodb/entries/${id}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    },
    'updateEntry',
  )
}

export async function deleteEntry(id: number): Promise<void> {
  await request<void>(`/api/nocodb/entries/${id}`, { method: 'DELETE' }, 'deleteEntry')
}

export async function listDevNotes(params: {
  status?: DevNote['Status']
  type?: DevNote['Type']
} = {}): Promise<DevNote[]> {
  const search = new URLSearchParams()
  if (params.status) search.set('status', params.status)
  if (params.type) search.set('type', params.type)
  const json = await request<{ list?: DevNote[] }>(
    `/api/devnotes?${search}`,
    {},
    'listDevNotes',
  )
  return json.list ?? []
}

export async function createDevNote(note: {
  title: string
  description?: string
  type: DevNote['Type']
  severity?: DevNote['Severity']
  page?: string
  userAgent?: string
  source?: 'manual' | 'ai'
  /**
   * Inline base64 data URLs to upload as NocoDB attachments. The server
   * pipes each through the storage upload endpoint and stores the resulting
   * metadata on the Attachment column.
   */
  attachmentDataUrls?: string[]
}): Promise<DevNote> {
  return request<DevNote>(
    '/api/devnotes',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(note),
    },
    'createDevNote',
  )
}

export async function updateDevNote(id: number, patch: Partial<DevNote>): Promise<DevNote> {
  return request<DevNote>(
    `/api/devnotes/${id}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    },
    'updateDevNote',
  )
}

export async function deleteDevNote(id: number): Promise<void> {
  await request<void>(`/api/devnotes/${id}`, { method: 'DELETE' }, 'deleteDevNote')
}

// ───── Meals (saved-meal templates, devnote #55) ─────────────────────

export interface MealCreateInput {
  title: string
  description?: string
  calories: number
  protein: number
  carbs: number
  fat: number
  tags?: string
  /** Inline base64 data URLs to upload as photo attachments. */
  photoDataUrls?: string[]
}

export type MealUpdateInput = Partial<MealCreateInput>

export async function listMeals(params: {
  query?: string
  sort?: 'recent' | 'usage'
} = {}): Promise<Meal[]> {
  const search = new URLSearchParams()
  if (params.query) search.set('query', params.query)
  if (params.sort) search.set('sort', params.sort)
  const json = await request<{ list?: Meal[] }>(
    `/api/meals?${search}`,
    {},
    'listMeals',
  )
  return json.list ?? []
}

export async function createMeal(input: MealCreateInput): Promise<Meal> {
  return request<Meal>(
    '/api/meals',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    'createMeal',
  )
}

export async function updateMeal(id: number, patch: MealUpdateInput): Promise<Meal> {
  return request<Meal>(
    `/api/meals/${id}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    },
    'updateMeal',
  )
}

export async function deleteMeal(id: number): Promise<void> {
  await request<void>(`/api/meals/${id}`, { method: 'DELETE' }, 'deleteMeal')
}

/**
 * Log a saved meal as a fresh FoodEntry without going through the chat
 * / LLM path. Mirrors the AI tool `log_saved_meal({ meal_id })`
 * no-modifier behaviour: copies the meal's title/desc/macros into a
 * new FoodEntry and bumps the meal's UsageCount.
 *
 * Used by the Meals-list swipe-right shortcut (devnote #60).
 */
export async function logMeal(
  id: number,
  opts: { mealType?: string; clientNow?: string } = {},
): Promise<{ entry: FoodEntry }> {
  return request<{ entry: FoodEntry }>(
    '/api/meals/log',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        meal_id: id,
        meal_type: opts.mealType,
        clientNow: opts.clientNow,
      }),
    },
    'logMeal',
  )
}
