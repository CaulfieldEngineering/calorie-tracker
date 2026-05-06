import type { ChatMessage, FoodEntry } from './types'

export interface ChatRequest {
  messages: Array<{
    role: ChatMessage['role']
    content: ChatMessage['content']
    tool_call_id?: string
  }>
  model?: string
}

export interface ChatResponse {
  message: {
    role: 'assistant'
    content: string
  }
  usage?: { prompt_tokens: number; completion_tokens: number }
}

export async function postChat(body: ChatRequest): Promise<ChatResponse> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`chat failed (${res.status}): ${text}`)
  }
  return res.json()
}

export async function listEntries(params: {
  from?: string
  to?: string
}): Promise<FoodEntry[]> {
  const search = new URLSearchParams()
  if (params.from) search.set('from', params.from)
  if (params.to) search.set('to', params.to)
  const res = await fetch(`/api/nocodb/entries?${search}`)
  if (!res.ok) throw new Error(`listEntries failed (${res.status})`)
  const json = await res.json()
  return json.list ?? []
}

export async function createEntry(entry: Omit<FoodEntry, 'Id'>): Promise<FoodEntry> {
  const res = await fetch('/api/nocodb/entries', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(entry),
  })
  if (!res.ok) throw new Error(`createEntry failed (${res.status})`)
  return res.json()
}

export async function updateEntry(id: number, patch: Partial<FoodEntry>): Promise<FoodEntry> {
  const res = await fetch(`/api/nocodb/entries/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!res.ok) throw new Error(`updateEntry failed (${res.status})`)
  return res.json()
}

export async function deleteEntry(id: number): Promise<void> {
  const res = await fetch(`/api/nocodb/entries/${id}`, { method: 'DELETE' })
  if (!res.ok) throw new Error(`deleteEntry failed (${res.status})`)
}
