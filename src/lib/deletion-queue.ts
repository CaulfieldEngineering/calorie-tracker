/**
 * Manual-deletion queue (devnote #62).
 *
 * When the user swipes to delete a FoodEntry from the Diary, we record a
 * compact snapshot of what was removed and stash it in sessionStorage.
 * On the next chat send, the Chat page reads the queue, formats it into a
 * `[USER ACTION CONTEXT]` block, sends it as `userActionContext` on the
 * /api/chat call (server injects into the system prompt for ONE turn),
 * and clears the items it sent.
 *
 * Why this exists: the AI's today's-entries context refreshes from the
 * database on every turn, so a manual deletion would silently disappear.
 * If the user's next message refers to the deleted item ("actually log it
 * as a snack instead"), the AI needs to know what they mean. This block
 * gives it that context exactly once — it's an event log, not state.
 *
 * Why sessionStorage (not localStorage): a tab-scoped queue. We don't
 * want a deletion from yesterday's tab leaking into today's first chat
 * message. If the user closes the app before chatting, the context is
 * lost — that's fine; they can re-state intent.
 *
 * Why not just send the FoodEntry verbatim: the row may carry photo
 * attachments, citations, etc. that bloat the prompt and aren't useful
 * for the AI to reason about a deletion. We extract just the fields a
 * person would name: title, time, meal, macros, short description.
 */

import type { FoodEntry } from './types'
import { deriveEntryTitle } from './types'
import { parseEntryDateTime } from './time'

const STORAGE_KEY = 'calorie-tracker.deletion-queue.v1'
/** Stash for >25 deletions is almost certainly stale; cap to keep prompts tight. */
const MAX_QUEUE = 25

export interface QueuedDeletion {
  /** The DB Id of the deleted entry — useful only for de-dupe. Not echoed. */
  entryId: number
  title: string
  /** Original DateTime as it was on the entry. UTC ISO from NocoDB. */
  dateTime: string
  meal: string
  calories: number
  protein: number
  carbs: number
  fat: number
  /** Description, trimmed; empty when the entry didn't carry one. */
  description: string
  /** Epoch ms — used as a stable id for clear-on-send. */
  deletedAt: number
}

type Listener = () => void
const listeners = new Set<Listener>()

function readRaw(): QueuedDeletion[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as QueuedDeletion[]) : []
  } catch {
    return []
  }
}

function writeRaw(items: QueuedDeletion[]): void {
  try {
    if (items.length === 0) {
      sessionStorage.removeItem(STORAGE_KEY)
    } else {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(items))
    }
  } catch {
    // sessionStorage can throw in private mode / quota. Ignore — the worst
    // case is the AI doesn't get the deletion context, which is recoverable.
  }
  for (const cb of listeners) cb()
}

/** Capture an entry the user just deleted. Idempotent on entryId. */
export function queueDeletion(entry: FoodEntry): void {
  if (entry.Id == null) return
  const cur = readRaw().filter((q) => q.entryId !== entry.Id)
  const next: QueuedDeletion = {
    entryId: entry.Id,
    title: deriveEntryTitle(entry),
    dateTime: entry.DateTime ?? '',
    meal: entry.Meal ?? '',
    calories: Math.round(entry.Calories ?? 0),
    protein: Math.round(entry.Protein_g ?? 0),
    carbs: Math.round(entry.Carbs_g ?? 0),
    fat: Math.round(entry.Fat_g ?? 0),
    description: (entry.Description ?? '').trim(),
    deletedAt: Date.now(),
  }
  const merged = [...cur, next].slice(-MAX_QUEUE)
  writeRaw(merged)
}

/** Read without clearing — for the Chat-tab badge and for send-time prep. */
export function peekDeletions(): QueuedDeletion[] {
  return readRaw()
}

/**
 * Clear specific items by entryId. Used by Chat after a successful
 * send so any deletions queued WHILE the request was in flight stay
 * queued for the next send.
 *
 * Identity is entryId rather than deletedAt because deletedAt can
 * collide when multiple swipe-deletes fire within the same
 * millisecond — Date.now() is coarse, and a Diary row can issue
 * three concurrent deletes faster than that. entryId is guaranteed
 * unique in the queue (queueDeletion dedupes on it).
 */
export function clearDeletions(entryIds: number[]): void {
  if (entryIds.length === 0) return
  const drop = new Set(entryIds)
  const next = readRaw().filter((q) => !drop.has(q.entryId))
  writeRaw(next)
}

/** Subscribe to queue changes — used by the nav badge. Returns unsubscribe. */
export function subscribeDeletions(cb: Listener): () => void {
  listeners.add(cb)
  // Cross-tab updates also flow through the storage event.
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || e.key == null) cb()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(cb)
    window.removeEventListener('storage', onStorage)
  }
}

/**
 * Format the queue into a single system-prompt block. Returns an empty
 * string when the queue is empty — caller can pass that straight through
 * and the server will skip injecting an empty block.
 *
 * Block shape (kept tight; the AI's instructions in BASE_SYSTEM document
 * the wrapper tags so the model knows how to interpret this):
 *
 *   [USER ACTION CONTEXT]
 *   The user manually deleted N entry/entries from the Diary since last chat:
 *     - "Title" (Meal, time, kcal: P# C# F#) — short description
 *   [End USER ACTION CONTEXT]
 */
export function formatDeletionsForPrompt(items: QueuedDeletion[]): string {
  if (items.length === 0) return ''
  const lines = items.map((q) => {
    const time = formatLocalTime(q.dateTime)
    const macros = `${q.calories} kcal: P${q.protein} C${q.carbs} F${q.fat}`
    const meta = [q.meal, time, macros].filter(Boolean).join(', ')
    const desc = q.description ? ` — ${truncate(q.description, 100)}` : ''
    return `  - "${q.title}" (${meta})${desc}`
  })
  const noun = items.length === 1 ? 'entry' : 'entries'
  return [
    '[USER ACTION CONTEXT]',
    `The user manually deleted ${items.length} ${noun} from the Diary since the last chat. They are gone from the database; do not re-create them unless asked. If the user's next message references one of these (e.g. "log it again as a snack"), use this list to know what they mean.`,
    ...lines,
    '[End USER ACTION CONTEXT]',
  ].join('\n')
}

function formatLocalTime(iso: string): string {
  if (!iso) return ''
  const d = parseEntryDateTime(iso)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function truncate(s: string, max: number): string {
  const oneLine = s.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= max) return oneLine
  return oneLine.slice(0, max - 1).replace(/[\s,]+$/, '') + '…'
}
