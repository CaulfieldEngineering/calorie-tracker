import { describe, it, expect, beforeEach } from 'vitest'
import {
  loadPersistedChatError,
  savePersistedChatError,
  clearPersistedChatError,
  type QueuedChatMessage,
} from './chat-error'

/**
 * Regression coverage for the persistent chat-error banner (#118).
 *
 * The bugs we're guarding against:
 *  - error banner vanishing on tab-switch remount (the original bug)
 *  - queue + paused state dropping so the "Send next anyway" /
 *    "Cancel N queued" recovery buttons don't render after restore
 *  - corrupted sessionStorage payloads crashing the load path
 *  - empty / null message accidentally surfacing as a banner
 */

function makeQueueItem(overrides: Partial<QueuedChatMessage> = {}): QueuedChatMessage {
  return {
    id: 'q1',
    content: 'queued message body',
    attachments: [],
    preview: 'queued message body',
    queuedAt: Date.now(),
    ...overrides,
  }
}

describe('chat-error persistence', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  it('returns null when nothing is stored', () => {
    expect(loadPersistedChatError()).toBeNull()
  })

  it('roundtrips a full error state', () => {
    const state = {
      message: 'AI failed: 500 internal',
      bugId: 42,
      paused: true,
      queue: [makeQueueItem(), makeQueueItem({ id: 'q2', preview: 'second' })],
    }
    savePersistedChatError(state)
    const restored = loadPersistedChatError()
    expect(restored).toEqual(state)
  })

  it('clears the persisted state', () => {
    savePersistedChatError({
      message: 'oops',
      bugId: null,
      paused: false,
      queue: [],
    })
    expect(loadPersistedChatError()).not.toBeNull()
    clearPersistedChatError()
    expect(loadPersistedChatError()).toBeNull()
  })

  it('rejects empty messages (no banner spam on restore)', () => {
    sessionStorage.setItem(
      'chat.lastError',
      JSON.stringify({ message: '', bugId: null, paused: false, queue: [] }),
    )
    expect(loadPersistedChatError()).toBeNull()
  })

  it('survives corrupted JSON', () => {
    sessionStorage.setItem('chat.lastError', '{not-json}')
    expect(loadPersistedChatError()).toBeNull()
  })

  it('coerces missing optional fields to safe defaults', () => {
    sessionStorage.setItem(
      'chat.lastError',
      JSON.stringify({ message: 'something failed' }),
    )
    expect(loadPersistedChatError()).toEqual({
      message: 'something failed',
      bugId: null,
      paused: false,
      queue: [],
    })
  })

  it('normalises a non-array queue back to empty', () => {
    sessionStorage.setItem(
      'chat.lastError',
      JSON.stringify({ message: 'x', bugId: 7, paused: true, queue: 'broken' }),
    )
    const restored = loadPersistedChatError()
    expect(restored?.queue).toEqual([])
    expect(restored?.bugId).toBe(7)
    expect(restored?.paused).toBe(true)
  })
})
