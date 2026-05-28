/**
 * Persistent chat-error state (devnote #118).
 *
 * The red error banner in Chat.tsx used to live in React component
 * state. When the user tab-switched away from Chat (PageHeader nav to
 * Diary / Meals / Settings) and back, the component unmounted, the
 * state reset, and the banner — along with any queue / paused
 * recovery context — vanished. Joe's last action lost context the
 * moment he checked anything else.
 *
 * This module persists the user-visible error and its associated
 * queue + paused state in sessionStorage so a tab-switch remount
 * restores everything as Joe left it. sessionStorage (not
 * localStorage) is intentional: state ages out when the tab closes
 * so a brand-new PWA launch starts fresh, but everything within the
 * current tab session survives navigation.
 *
 * What we persist:
 *  - The user-facing error message (string)
 *  - The auto-bug devnote id (#79), so the "(reported automatically
 *    · bug #N)" line restores on remount
 *  - The `paused` flag from the drain-on-failure path (#78) so the
 *    "Send next anyway" / "Cancel N queued" recovery buttons stay
 *    rendered
 *  - The queue itself, so the queue chip above the composer (and
 *    the recovery button's N-count) stays correct
 *
 * What we DO NOT persist:
 *  - The error-report `detail` map. detail's only purpose is the
 *    initial setError → reportError handoff; on restore the bug is
 *    already filed, so detail isn't useful.
 *  - The deletion queue (#62). That's already persistent in its own
 *    module (deletion-queue.ts) — peekDeletions / clearDeletions —
 *    so any user-action context attached to a failed send naturally
 *    survives without us having to mirror it here.
 *  - In-flight `pending` state. The original chat request died with
 *    the failure; restoring with pending=true would leave the UI in
 *    a permanent "Thinking…" state.
 *
 * The key is `chat.lastError` (singular, matches Joe's spec). Only
 * the most recent error is kept — successive errors overwrite.
 */

import type { ChatMessage, NocoAttachmentMeta } from './types'

/**
 * One queued message (#78). Lifted out of ChatPage so this module
 * can persist + restore the queue without duplicating the shape.
 * Mirrors the QueuedMessage interface that used to live inline in
 * Chat.tsx.
 */
export interface QueuedChatMessage {
  id: string
  content: ChatMessage['content']
  attachments: NocoAttachmentMeta[]
  /** Plain-text preview used in the queue chip — derived from content. */
  preview: string
  queuedAt: number
}

export interface PersistedChatErrorState {
  message: string
  bugId: number | null
  paused: boolean
  queue: QueuedChatMessage[]
}

const KEY = 'chat.lastError'

export function loadPersistedChatError(): PersistedChatErrorState | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PersistedChatErrorState>
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.message !== 'string' || parsed.message.length === 0) return null
    return {
      message: parsed.message,
      bugId: typeof parsed.bugId === 'number' ? parsed.bugId : null,
      paused: !!parsed.paused,
      queue: Array.isArray(parsed.queue) ? (parsed.queue as QueuedChatMessage[]) : [],
    }
  } catch {
    return null
  }
}

export function savePersistedChatError(state: PersistedChatErrorState): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // Storage full or disabled — fail silent. The error stays in
    // React state for this mount cycle; only the tab-switch
    // persistence is lost.
  }
}

export function clearPersistedChatError(): void {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // ignore
  }
}
