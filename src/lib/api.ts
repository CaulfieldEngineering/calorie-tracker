import type { ChatHistoryFull, ChatHistoryRow, ChatMessage, DevNote, FoodEntry } from './types'

export interface ChatRequestMessage {
  role: ChatMessage['role']
  content: ChatMessage['content']
  tool_call_id?: string
  tool_calls?: ChatMessage['tool_calls']
}

export interface ChatRequest {
  messages: ChatRequestMessage[]
  model?: string
  clientNow?: string
  conversationId?: number | null
}

export interface ChatResponse {
  newMessages: ChatRequestMessage[]
  conversationId: number | null
  /** Set when server failed to save this turn to NocoDB; turn is in memory only. */
  persistError?: string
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

export async function listConversations(limit = 50): Promise<ChatHistoryRow[]> {
  const json = await request<{ list?: ChatHistoryRow[] }>(
    `/api/chathistory?limit=${limit}`,
    {},
    'listConversations',
  )
  return json.list ?? []
}

export async function loadConversation(id: number): Promise<ChatHistoryFull> {
  return request<ChatHistoryFull>(`/api/chathistory/${id}`, {}, 'loadConversation')
}

export async function deleteConversation(id: number): Promise<void> {
  await request<void>(`/api/chathistory/${id}`, { method: 'DELETE' }, 'deleteConversation')
}
