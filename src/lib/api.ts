import type { ChatHistoryRow, ChatMessage, DevNote, FoodEntry } from './types'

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

async function request<T>(
  url: string,
  init: RequestInit = {},
  label = 'request',
): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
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
  return res.json() as Promise<T>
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
