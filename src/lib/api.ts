import type {
  ChatHistoryRow,
  ChatMessage,
  DevNote,
  FoodEntry,
  Meal,
  NocoAttachmentMeta,
} from './types'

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
  /**
   * Pre-formatted [USER ACTION CONTEXT] block describing things the user
   * did directly in the app UI between the previous assistant message
   * and this send (currently: manual diary deletions — devnote #62).
   * Server injects it into the system prompt for THIS turn only and does
   * not persist it. Client clears its local queue on success. Empty
   * string / undefined skips injection.
   */
  userActionContext?: string
  /**
   * NocoDB attachment metadata for images that were uploaded SEPARATELY
   * via /api/upload-images before this chat call (devnote #67). When
   * present, the server uses these to populate the ChatHistory row's
   * Attachments column directly — `message.content` carries hosted URLs
   * (no `data:` URLs) so the chat-call payload stays small. Order
   * matches the order images appear in the user message's content
   * parts. Empty / undefined → server falls back to its legacy
   * data-URL-upload path inside persistMessage (still works, just
   * subject to Vercel's ~4.5 MB function-payload limit).
   */
  userMessageAttachments?: NocoAttachmentMeta[]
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
 * fetch wrapper with retry-and-backoff for transient failures.
 *
 * Why retry: bug #25 ("Load failed" after many messages) is the Safari/iOS
 * generic message for any aborted fetch — most often a Vercel cold start, a
 * dropped connection during keyboard transitions, or a NocoDB hiccup.
 *
 * Why exponential backoff (devnote #64): NocoDB Cloud's free-tier 429
 * (ThrottlerException) was only being retried once at 250ms — almost
 * useless against bursty navigation that lights up the rate limiter. We
 * now do up to 4 attempts (idempotent verbs only) with ~500ms / ~1s /
 * ~2s ± 25% jitter so concurrent retriers don't synchronise.
 *
 * Non-idempotent verbs (POST/PATCH/DELETE) still get a single attempt —
 * we don't want to double-create / double-update on a flaky 429. The
 * server-side mirror in api/_lib/nocodb.ts handles those retries
 * internally where it's safe (each call is a single NocoDB op).
 *
 * Errors are normalized to a stable "label (status): detail" shape so the UI
 * can render meaningful copy instead of the bare TypeError.
 */
const TRANSIENT_STATUS = new Set([0, 408, 425, 429, 500, 502, 503, 504])
const MAX_IDEMPOTENT_ATTEMPTS = 4
const BASE_DELAY_MS = 500

function isTransientStatus(status: number): boolean {
  return TRANSIENT_STATUS.has(status)
}

function isIdempotent(method: string | undefined): boolean {
  if (!method) return true
  const m = method.toUpperCase()
  return m === 'GET' || m === 'HEAD'
}

function backoffDelay(attempt: number): number {
  const base = BASE_DELAY_MS * Math.pow(2, attempt - 1)
  const jitter = base * 0.5 * (Math.random() - 0.5) * 2 // ±25%
  return Math.max(50, Math.round(base + jitter))
}

async function request<T>(
  url: string,
  init: RequestInit = {},
  label = 'request',
): Promise<T> {
  const maxAttempts = isIdempotent(init.method) ? MAX_IDEMPOTENT_ATTEMPTS : 1
  let lastErr: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init)
      if (!res.ok) {
        if (isTransientStatus(res.status) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, backoffDelay(attempt)))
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
      // Network-level fetch error (TypeError/AbortError). Don't retry on
      // explicit aborts.
      const isAbort = err instanceof DOMException && err.name === 'AbortError'
      if (isAbort) throw err
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, backoffDelay(attempt)))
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

/**
 * Upload a single image data URL to NocoDB storage, returning the
 * resulting attachment metadata (devnote #67). Used by the chat compose
 * flow to pre-upload images BEFORE calling /api/chat so the chat-call
 * body never contains inline image bytes.
 *
 * Each call sends one image (~250 KB after compression), well under
 * Vercel's ~4.5 MB function-payload limit. The endpoint deliberately
 * accepts a single image per request — batching would put us right
 * back at the limit we're trying to avoid.
 */
export async function uploadImage(dataUrl: string): Promise<NocoAttachmentMeta> {
  const json = await request<{ attachment: NocoAttachmentMeta }>(
    '/api/upload-images',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: dataUrl }),
    },
    'uploadImage',
  )
  return json.attachment
}

/**
 * Persist a synthetic chat event for a UI-driven action so it renders
 * as an EventCard alongside AI-driven actions (devnote #66). Currently
 * supports `manual_delete`. The endpoint writes assistant + tool rows
 * to ChatHistory but does NOT trigger the LLM — it's a pure database
 * write. The next chat fetch surfaces the new card.
 */
export async function recordManualDeletionEvent(entry: FoodEntry): Promise<void> {
  await request<{ ok: boolean }>(
    '/api/chat-event',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'manual_delete', entry }),
    },
    'recordManualDeletionEvent',
  )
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
  source?: 'manual' | 'ai' | 'auto'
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
