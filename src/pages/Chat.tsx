import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ChatContentPart,
  ChatHistoryRow,
  ChatMessage,
  ChatRole,
  ToolCall,
  ToolResult,
} from '../lib/types'
import { listChatMessages, postChatStream, uploadImage } from '../lib/api'
import type { NocoAttachmentMeta } from '../lib/types'
import { loadSettings } from '../lib/settings'
import { localIsoNow } from '../lib/time'
import {
  clearDeletions,
  formatDeletionsForPrompt,
  peekDeletions,
} from '../lib/deletion-queue'
import { getComposerFocused, setComposerFocused, subscribeComposerFocus } from '../lib/composer-focus'
import { reportError } from '../lib/errorReporter'
import {
  clearPersistedChatError,
  loadPersistedChatError,
  savePersistedChatError,
  type QueuedChatMessage,
} from '../lib/chat-error'
import {
  dividerKind,
  formatDayDivider,
  formatDivider,
  hasVisibleAssistantReply,
  previewText,
  shouldFireTimeoutWatchdog,
  TIMEOUT_BANNER_MESSAGE,
} from '../lib/chat-helpers'
import {
  fileToAttachment,
  filesToAttachments,
  MAX_IMAGES_PER_SEND,
  type ImageAttachment,
} from '../lib/images'
import { seedCacheFromToolResult } from '../lib/diary-cache'
import { AttachButton } from '../components/AttachButton'
import { CameraCapture } from '../components/CameraCapture'
import { OPEN_CAMERA_EVENT } from '../components/NativeBridges'
import { EventCard } from '../components/EventCard'
import { Camera as CameraIcon, Square as StopIcon } from 'lucide-react'
import { ImageLightbox } from '../components/ImageLightbox'
import { Markdown } from '../components/Markdown'
import { PageHeader } from '../components/PageHeader'

function uid() {
  return Math.random().toString(36).slice(2, 10)
}

const GREETING: ChatMessage = {
  id: 'greeting',
  role: 'assistant',
  content: 'Send a photo, label, or description of what you ate.',
  createdAt: 0,
}

const CACHE_KEY = 'calorie-tracker.chat.v3'

interface ChatCache {
  messages: ChatMessage[]
}

/**
 * Replace ALL image URLs with a placeholder before caching to localStorage.
 *
 * data: URLs were already swapped here (otherwise the cache balloons), but
 * hosted signedUrls also need to go: NocoDB Cloud bakes a presigned S3 URL
 * into the row at upload time and our test confirmed it does NOT regenerate
 * on read for our chat-history rows. The presign expires after ~2h, so a
 * cached signedUrl is guaranteed to render as a broken image on a
 * later visit (devnote bug #33). Server fetch on chat mount re-supplies
 * the URL fresh.
 */
function stripImagesForCache(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m
    return {
      ...m,
      content: m.content.map((p) => {
        if (p.type === 'image_url') {
          return { type: 'image_url' as const, image_url: { url: '__cached_image__' } }
        }
        return p
      }),
    }
  })
}

function readCache(): ChatCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as ChatCache
    if (!Array.isArray(parsed.messages)) return null
    return parsed
  } catch {
    return null
  }
}

function writeCache(cache: ChatCache) {
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ messages: stripImagesForCache(cache.messages) }),
    )
  } catch {
    try {
      localStorage.removeItem(CACHE_KEY)
    } catch {
      // ignore
    }
  }
}

/** Convert a ChatHistory row to the ChatMessage shape used by the UI. */
function rowToMessage(row: ChatHistoryRow): ChatMessage {
  // Parse Attachments — NocoDB returns array on read with fresh signedUrl.
  let attachments: import('../lib/types').NocoAttachmentMeta[] = []
  if (Array.isArray(row.Attachments)) {
    attachments = row.Attachments
  } else if (typeof row.Attachments === 'string' && row.Attachments) {
    try {
      const parsed = JSON.parse(row.Attachments)
      if (Array.isArray(parsed)) attachments = parsed
    } catch {
      // ignore
    }
  }

  // Content. Legacy fallback: data-URL-bearing rows from before the
  // attachments column existed stored a JSON array in Content.
  let textOrParts: ChatMessage['content'] = row.Content ?? null
  if (typeof textOrParts === 'string' && textOrParts.startsWith('[')) {
    try {
      const parsed = JSON.parse(textOrParts)
      if (Array.isArray(parsed)) textOrParts = parsed
    } catch {
      // not JSON, leave as string
    }
  }

  let content: ChatMessage['content']
  if (attachments.length > 0) {
    const parts: ChatContentPart[] = []
    if (typeof textOrParts === 'string' && textOrParts.length > 0) {
      parts.push({ type: 'text', text: textOrParts })
    } else if (Array.isArray(textOrParts)) {
      // Legacy row with parts in Content — keep text parts only.
      for (const p of textOrParts) if (p.type === 'text') parts.push(p)
    }
    for (const att of attachments) {
      const url = att.signedUrl ?? att.url
      if (url) parts.push({ type: 'image_url', image_url: { url } })
    }
    content = parts
  } else {
    content = textOrParts
  }

  let tool_calls: ToolCall[] | undefined
  if (typeof row.ToolCalls === 'string' && row.ToolCalls) {
    try {
      const parsed = JSON.parse(row.ToolCalls)
      if (Array.isArray(parsed)) tool_calls = parsed as ToolCall[]
    } catch {
      // ignore
    }
  }
  return {
    id: `db-${row.Id}`,
    role: row.Role as ChatRole,
    content,
    tool_calls,
    tool_call_id: row.ToolCallId ?? undefined,
    createdAt: row.CreatedAt ? Date.parse(row.CreatedAt.replace(' ', 'T')) || Date.now() : Date.now(),
  }
}

function hasImages(content: ChatMessage['content']): boolean {
  return Array.isArray(content) && content.some((p) => p.type === 'image_url')
}

export function ChatPage() {
  const initial = readCache()
  // #146 — messagesRef tracks the latest messages array WITHOUT
  // forcing the watchdog effect to reset on every render. The
  // 120s pending watchdog uses this ref to check "did the AI
  // already respond?" at fire time. Sync via useEffect below.
  const messagesRef = useRef<ChatMessage[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>(
    initial?.messages.length ? initial.messages : [GREETING],
  )
  // Initial input pulls a one-shot draft from sessionStorage so external
  // entry points (the Meals page "Log This Meal" CTA, devnote #55) can
  // pre-fill the composer without coupling Chat to those screens. The
  // value is consumed-and-cleared on mount; subsequent visits start
  // empty.
  const [input, setInput] = useState(() => {
    try {
      const draft = sessionStorage.getItem('chat_draft')
      if (draft) sessionStorage.removeItem('chat_draft')
      return draft ?? ''
    } catch {
      return ''
    }
  })
  const [staged, setStaged] = useState<ImageAttachment[]>([])
  /**
   * Custom multi-shot camera (devnote #145). Opened by the camera
   * button in the composer or the widget's calorietracker://camera
   * deep link (OPEN_CAMERA_EVENT from NativeBridges).
   */
  const [cameraOpen, setCameraOpen] = useState(false)
  const [pending, setPending] = useState(false)
  /**
   * perf/model-routing-tiered — dev-only HUD. When the page is opened
   * with `?debug=1`, show which tier/model the server autonomously
   * routed the most recent turn to. Never shown in normal use — Joe's
   * spec is autonomous routing with no user-facing model surface.
   */
  const debugHud = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('debug') === '1'
    } catch {
      return false
    }
  }, [])
  const [lastRouted, setLastRouted] = useState<{ model: string; tier?: string } | null>(null)

  // Widget deep link calorietracker://camera -> open the custom camera.
  useEffect(() => {
    const open = () => setCameraOpen(true)
    window.addEventListener(OPEN_CAMERA_EVENT, open)
    return () => window.removeEventListener(OPEN_CAMERA_EVENT, open)
  }, [])
  /**
   * Human-readable status shown in place of "Thinking…" while a tool
   * is executing (devnote #96). Derived from polling /api/chathistory
   * during `pending` and finding the latest assistant row with an
   * un-resulted tool_call. null when no tool is in flight (the AI is
   * generating text or deciding what to do next) — the UI falls back
   * to "Thinking…" in that case.
   */
  const [liveStatus, setLiveStatus] = useState<string | null>(null)
  /**
   * In-progress assistant content streamed token-by-token (#113).
   * Renders below the message list while `pending` is true. Cleared
   * automatically when pending flips false or when a new assistant
   * round begins (see the assistant_start handler in fireMessage).
   */
  const [streamingText, setStreamingText] = useState<string>('')
  /**
   * Desktop = hover-capable + fine pointer (#114). On desktop plain
   * Enter sends and Shift+Enter inserts a newline — the iMessage /
   * Slack / Discord convention. Mobile (touch) keeps Enter = newline
   * because Shift+Enter on a soft keyboard is awkward and the Send
   * button is the canonical submit there.
   *
   * Read once on mount; we re-evaluate on media-query change so a
   * Chromebook-style touch-to-mouse switch updates the binding.
   */
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches
  })
  /**
   * Error + queue + paused all hydrate from sessionStorage on mount
   * (devnote #118). Without this, a tab-switch away from Chat
   * unmounts the page and resets the banner — Joe used to lose
   * "AI failed: …" the moment he checked Diary. The persisted
   * snapshot also restores the queue and the paused flag so the
   * "Send next anyway" / "Cancel N queued" recovery buttons remain
   * available.
   *
   * Read the snapshot exactly once via useState's lazy initializer
   * so the read happens at mount and never re-runs on subsequent
   * renders. The setter is unused — only the initial value matters
   * here; live persistence updates flow through the sync useEffect
   * below.
   */
  const [initialPersistedError] = useState(() => loadPersistedChatError())
  const [error, setError] = useState<string | null>(
    initialPersistedError?.message ?? null,
  )
  /**
   * NocoDB devnote ID for the most-recently auto-reported error
   * (#79). Surfaced as a muted "(reported automatically · bug #N)"
   * line under the red banner. Cleared whenever `error` clears.
   * Hydrated from persistence so the bug id survives tab-switch.
   */
  const [reportedBugId, setReportedBugId] = useState<number | null>(
    initialPersistedError?.bugId ?? null,
  )
  /**
   * setError wrapper that ALSO files an auto-bug to NocoDB so Joe
   * doesn't have to screenshot + manually report (#79). Passing null
   * just clears the banner without reporting. Component context is
   * baked in so reportError's dedupe key is stable across renders.
   */
  const setUiError = useCallback((message: string | null, detail?: Record<string, unknown>) => {
    setError(message)
    setReportedBugId(null)
    if (!message) return
    void reportError(message, { component: 'chat', detail }).then((id) => {
      if (id != null) setReportedBugId(id)
    })
  }, [])
  /**
   * Message queue (devnote #78). While a chat call is in flight the
   * Send button switches to "Queue+" and any further sends land here
   * instead of firing immediately. A drain effect below pops one item
   * at a time after the in-flight call finishes. Image attachments are
   * uploaded at queue time (not drain time) so the drain step is a
   * single fast chat call per message. Shape lives in lib/chat-error
   * so persistence + restore use the same type.
   */
  const [queue, setQueue] = useState<QueuedChatMessage[]>(
    initialPersistedError?.queue ?? [],
  )
  /** True while a queue add is in progress (uploads in flight). */
  const [isQueuing, setIsQueuing] = useState(false)
  /**
   * Paused: a drained message just errored, so don't auto-fire the
   * next. The user picks "Send next anyway" or "Cancel queued". Lifted
   * out of the drain effect so the UI can reflect it.
   */
  const [paused, setPaused] = useState(initialPersistedError?.paused ?? false)

  /**
   * Persist (or clear) the error+queue+paused snapshot whenever any
   * of the four inputs change (devnote #118). Single source of truth
   * — no setError site needs to know about sessionStorage. When
   * `error` is null we wipe the persisted record entirely so a
   * remount starts clean (consistent with "successful send clears
   * the banner").
   */
  useEffect(() => {
    if (!error) {
      clearPersistedChatError()
      return
    }
    savePersistedChatError({
      message: error,
      bugId: reportedBugId,
      paused,
      queue,
    })
  }, [error, reportedBugId, paused, queue])

  /**
   * Manual dismiss for the red banner (devnote #118 — Joe's #4).
   * Tapping × clears the error, the persisted snapshot, AND any
   * queued/paused state. The recovery buttons inside the banner
   * ("Send next anyway" / "Cancel N queued") are the dedicated paths
   * for keeping the queue — pressing × is the "fresh start" exit,
   * so we wipe everything that was tied to the failed send.
   */
  const dismissError = useCallback(() => {
    setUiError(null)
    setPaused(false)
    setQueue([])
  }, [setUiError])
  /** Mutex preventing the drain effect from double-firing while a
   *  drained chat call is mid-flight (React batches setPending so the
   *  effect can otherwise re-trigger before the pending=true commits). */
  const drainingRef = useRef(false)
  /**
   * Auto-continuation chain state (devnote #128). When the server's
   * soft watchdog fires and returns partialContinuation, the client
   * auto-fires "Continue." up to MAX_AUTO_CONTINUE times in a row
   * before falling back to the manual Continue button (#127). Counts
   * reset to 0 on every user-initiated send so each new ask starts
   * a fresh chain.
   *
   * Ref instead of state because the counter is read and written
   * across fireMessage invocations that don't share a React render
   * cycle — a state value would lag by one render. setMessages /
   * pending below drive the visible UI; this ref is pure plumbing.
   */
  // Capped 5 -> 2 (token-cost-audit). Each auto-continue is a FRESH
  // full-context handler() that re-runs the tool-round loop from round 0,
  // so a runaway chain is the single largest cost EVENT (a real 6/14
  // chain hit an OpenRouter 402). 2 continuations still cover ~3 min of
  // work given MAX_TOOL_ROUNDS=8 per call; beyond that the manual
  // Continue button takes over.
  const MAX_AUTO_CONTINUE = 2
  const autoContinueCountRef = useRef(0)
  /**
   * Bumped whenever fireMessage finishes with partialContinuation
   * AND the auto-continue counter still has room. A useEffect
   * watches this + the gates (pending / drainingRef / queue) and
   * fires the next "Continue." once the prior turn's cleanup
   * settles. Pure signal — value doesn't matter, only changes.
   */
  const [autoContinueTick, setAutoContinueTick] = useState(0)
  /**
   * #141 — runaway-loop guard. The auto-continue effect below has
   * [autoContinueTick, pending, queue, paused, isQueuing] in its deps,
   * so it re-runs every time ANY of those change — not just when the
   * tick bumps. Without a per-tick dedupe, a stuck non-zero tick (e.g.
   * the tick was bumped once on a real partialContinuation, then a
   * later turn errored without resetting it) re-fires `Continue.` on
   * every subsequent pending-toggle, producing the 47-retry 402 spam
   * Joe hit on 2026-06-12. This ref records the last tick we actually
   * dispatched for; the effect skips if the tick value hasn't moved.
   * Reset alongside the counter on user-initiated send and on every
   * chain-ending path (success-no-continuation, modelError, catch).
   */
  const lastFiredTickRef = useRef(0)
  /**
   * #142 — Stop button plumbing. Each fireMessage() creates a fresh
   * AbortController and stores it here; handleStop() reads it and
   * aborts the in-flight chat fetch. Null between turns. Cleared in
   * fireMessage's finally so an abort attempt after the turn settled
   * is a harmless no-op.
   */
  const chatAbortRef = useRef<AbortController | null>(null)
  /**
   * #205 — wall-clock of the last sign of assistant life: a streamed
   * token, a tool call/result phase event, or any SSE event from the
   * model. The pending watchdog consults this so a long agentic action
   * that keeps streaming/tool-calling never trips the false "took too
   * long" banner. Updated in fireMessage's stream callbacks; seeded to
   * the turn start by the watchdog effect.
   */
  const lastAssistantActivityRef = useRef(0)
  /**
   * UI surface for the chain. When > 1 the live-status indicator
   * shows "(continuation N of 5)" so the user can tell a long
   * task is running.
   */
  const [autoContinueProgress, setAutoContinueProgress] = useState(0)
  /**
   * Lightbox state is now a (urls, index) tuple instead of a single src.
   * Multi-image chat bubbles (devnote #36) open the lightbox with the
   * whole bubble's urls so the user can paginate left/right through them.
   */
  const [lightbox, setLightbox] = useState<{ urls: string[]; index: number } | null>(null)
  const openImages = useCallback((urls: string[], index: number) => {
    setLightbox({ urls, index })
  }, [])
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const bottomAnchorRef = useRef<HTMLDivElement>(null)
  const scrollContentRef = useRef<HTMLDivElement>(null)
  /**
   * Tracks whether the user is "pinned" to the bottom of the conversation.
   * iMessage-style behavior: if you're already at (or near) the bottom, new
   * messages auto-scroll into view. If you've deliberately scrolled up to read
   * earlier history, we leave you there. The threshold is generous (96px) so
   * the pin survives momentum scroll and keyboard-induced viewport shifts.
   */
  const pinnedToBottomRef = useRef(true)
  const didInitialScrollRef = useRef(false)

  // Persist cache on every change.
  useEffect(() => {
    writeCache({ messages })
  }, [messages])

  /**
   * Pull the full ChatHistory from the server and reconcile into
   * local state (used by both the post-send refresh and the #87
   * placeholder-leak guard). Silent on failure — the user's actual
   * send already succeeded; a stale-URL refresh failing is not
   * worth surfacing.
   */
  const refetchHistorySilent = useCallback(async () => {
    try {
      const rows = await listChatMessages()
      const restored = rows.map(rowToMessage)
      setMessages((cur) => {
        // Same guard as the mount effect — don't clobber a longer
        // local cache with a shorter server result.
        const localReal = cur.filter((m) => m.id !== 'greeting').length
        if (restored.length >= localReal) return restored
        return cur
      })
    } catch {
      // ignore — see jsdoc
    }
  }, [])

  /**
   * Cross-device sync (devnote #89). The Chat tab fetches on mount
   * and after every send, but if Joe sends from desktop while
   * mobile sits in the background, mobile never sees those messages
   * until it's next remounted. Refetch when the tab/window comes
   * back to the foreground OR when route navigation puts Chat in
   * view again.
   *
   * `visibilitychange` covers PWA backgrounding (iOS / desktop tab
   * switch). `focus` covers desktop window-focus changes that don't
   * always fire visibilitychange (e.g., alt-tab between two windows
   * of the same browser). Both fire refetchHistorySilent which has
   * its own no-op-on-noop semantics.
   */
  useEffect(() => {
    // #109 Phase 1.2 — dedupe + debounce. iOS PWA resume fires
    // visibilitychange AND focus back-to-back; previously both
    // triggered a refetchHistorySilent within <100 ms, doubling
    // the NocoDB load at exactly the worst moment. Now one timer
    // captures the resume window: whichever event fires first
    // schedules the refetch, and any subsequent event within
    // 250 ms is swallowed.
    let pendingTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleRefetch = (reason: string) => {
      if (pendingTimer != null) {
        console.log(`[chat-resume] ${reason} — debounced (already pending)`)
        return
      }
      pendingTimer = setTimeout(() => {
        pendingTimer = null
        console.log(`[chat-resume] firing refetch (trigger=${reason})`)
        void refetchHistorySilent()
      }, 250)
    }
    const onVisibility = () => {
      console.log('[chat-visibility]', document.visibilityState)
      if (document.visibilityState === 'visible') {
        scheduleRefetch('visibilitychange')
      } else {
        // When iOS opens the native photo picker (or anything else
        // that backgrounds the PWA), the textarea's onBlur often
        // doesn't fire before the page is hidden (#95). Clear the
        // composer-focused flag here on every hide so the next
        // visible tick starts clean.
        setComposerFocused(false)
        // Cancel any pending refetch — if we're going hidden the
        // resume burst hasn't completed yet and there's nothing to
        // refresh.
        if (pendingTimer != null) {
          clearTimeout(pendingTimer)
          pendingTimer = null
        }
      }
    }
    const onFocus = () => {
      console.log('[chat-focus] window focus')
      scheduleRefetch('focus')
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    return () => {
      if (pendingTimer != null) clearTimeout(pendingTimer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
    }
  }, [refetchHistorySilent])

  /**
   * Live tool-call status polling (devnote #96).
   *
   * While the chat is `pending` we poll /api/chathistory every ~1s,
   * find the latest assistant row with an un-resulted tool_call, and
   * surface a human-readable status ("Logging Chicken Burrito",
   * "Reading today's diary", etc.) in place of the flat "Thinking…"
   * indicator below.
   *
   * Server change in api/chat.ts (#96) persists each message as it's
   * produced, so the polling actually sees the boundary between
   * "assistant fires tool" and "tool result lands" rather than seeing
   * everything dump at the end of the turn.
   *
   * Polling stops the moment `pending` flips back to false. When
   * polling can't find an in-flight tool (between iterations, or the
   * AI is generating the final text response) we clear liveStatus
   * and the UI falls back to "Thinking…".
   *
   * Phase 2 would replace this with SSE streaming from /api/chat —
   * cleaner, single connection, no extra DB reads — but the polling
   * Phase 1 is enough for MVP and reuses the existing endpoint.
   */
  /**
   * Pending-state watchdog (devnote #100). Belt-and-suspenders for
   * any path where `pending` could stay true longer than the chat
   * call itself can possibly need. The client request() now has a
   * 65s hard timeout (#100 timeout layer) so this watchdog should
   * essentially never fire — but if some new path slips past that
   * (a future caller forgets to await, a layered promise leak, etc.)
   * the watchdog releases the UI within 120s instead of leaving Joe
   * staring at "Thinking…" indefinitely.
   *
   * On fire: force setPending(false), surface a soft error explaining
   * what happened, leave the user able to send again. The watchdog
   * is the LAST line of defence — preferred fix path is always the
   * client/server timeout layers.
   */
  // Keep messagesRef in sync (#146 watchdog needs latest messages
  // without forcing the watchdog effect to reset on every render).
  useEffect(() => {
    messagesRef.current = messages
  }, [messages])

  useEffect(() => {
    if (!pending) return
    // #205 — activity-aware watchdog. The old one-shot 120s timer
    // flashed a false "took too long" banner partway through long
    // agentic runs (#205/#206): the turn was working fine — streaming
    // tokens, firing tools — but the timer fired purely on elapsed
    // time. Now we poll and fire ONLY when the turn has run ≥120s AND
    // the assistant has gone silent ≥30s (no token / tool / SSE event)
    // AND no reply is on screen. lastAssistantActivityRef is poked by
    // every stream callback, so an actively-working turn keeps the
    // watchdog asleep indefinitely, while a genuinely hung one still
    // surfaces the warning (the "don't suppress real stalls"
    // guardrail). Refines #146 — whose inline post-hoc "AI already
    // responded" suppression was a band-aid for exactly this false
    // positive; the no-reply check now lives in the fire condition
    // (via shouldFireTimeoutWatchdog) — and composes with the #200
    // auto-dismiss.
    const startedAt = Date.now()
    lastAssistantActivityRef.current = startedAt
    const WATCHDOG_CHECK_MS = 5_000
    const interval = setInterval(() => {
      if (
        !shouldFireTimeoutWatchdog({
          now: Date.now(),
          pendingSince: startedAt,
          lastActivityAt: lastAssistantActivityRef.current,
          messages: messagesRef.current,
        })
      ) {
        return
      }
      clearInterval(interval)
      console.warn(
        '[chat] pending watchdog tripped — ≥120s elapsed, assistant silent ≥30s, no reply',
      )
      setPending(false)
      setUiError(TIMEOUT_BANNER_MESSAGE, { flow: 'chat-call', stage: 'watchdog' })
    }, WATCHDOG_CHECK_MS)
    return () => clearInterval(interval)
  }, [pending, setUiError])

  /**
   * #200 — defensive auto-dismiss for the soft-timeout banner.
   *
   * The watchdog's #146 suppression check (`aiAlreadyResponded`) is a
   * ONE-SHOT snapshot taken at the instant the 120s timer fires. If a
   * final assistant reply lands or is reconciled AFTER that instant,
   * nothing re-evaluates and the banner gets stuck coexisting with a
   * visible answer — exactly Joe's screenshot (#200), and the same
   * class as #146 → #186/#187 → #188/#189. The real-world trigger is
   * usually an iOS background→foreground cycle: timers are throttled
   * while backgrounded, so the watchdog fires late (or the
   * foreground `refetchHistorySilent` repopulates the reply) in a
   * window where the snapshot was stale.
   *
   * This effect turns the one-shot snapshot into a CONTINUOUS
   * invariant: re-check on every `messages` change and, the moment a
   * finished assistant reply is on screen, clear the timeout banner.
   *
   * Deliberately scoped to the timeout banner ONLY — gated on
   * `error === TIMEOUT_BANNER_MESSAGE`. Genuine errors (modelError,
   * persistError, upload failures) are a different string and are
   * never auto-cleared here. And when the watchdog fired on a turn
   * that genuinely produced NO reply, `hasVisibleAssistantReply`
   * stays false, so the legitimate "give it a moment" warning still
   * shows — per the #200 constraint, we suppress only when there's
   * clearly a successful response to coexist with.
   */
  useEffect(() => {
    if (error !== TIMEOUT_BANNER_MESSAGE) return
    if (!hasVisibleAssistantReply(messages)) return
    console.warn(
      '[chat] #200 — assistant reply present; dismissing stale soft-timeout banner',
    )
    // Intentional sync: reconcile the banner against the latest
    // (possibly server-refetched) message list. Runs at most once per
    // stale banner — setUiError(null) flips `error`, after which the
    // guard above early-returns. Same pattern the drain / auto-continue
    // effects use for this rule.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUiError(null)
  }, [messages, error, setUiError])

  // Live-status polling REMOVED in #103. The chat endpoint now
  // streams phase events via SSE (see postChatStream in lib/api.ts)
  // and drives liveStatus directly from the onPhase callback in
  // fireMessage. The old polling approach broke during NocoDB
  // throttle because the poll itself depended on NocoDB; the
  // streamed approach has zero NocoDB dependency for the indicator.
  // A small effect just clears liveStatus when pending flips false.
  useEffect(() => {
    if (!pending) return
    return () => {
      setLiveStatus(null)
      // #113 — clear the streaming buffer once the canonical
      // assistant message(s) are in `messages`. Avoids a flash of
      // the streamed text below the final bubble.
      setStreamingText('')
    }
  }, [pending])

  // Keep isDesktop in sync with media-query changes (#114). Mostly
  // matters on Chromebooks and devices that flip between touch and
  // mouse modes (e.g., Surface tablet docked vs. tablet).
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia('(hover: hover) and (pointer: fine)')
    const update = () => setIsDesktop(mql.matches)
    mql.addEventListener?.('change', update)
    return () => mql.removeEventListener?.('change', update)
  }, [])

  /**
   * Placeholder-leak guard (devnote #87). The `__cached_image__`
   * sentinel only legitimately appears in state right after initial
   * mount-from-cache, before the server fetch replaces it. If state
   * still carries it after a chat send / refetch cycle, something
   * upstream is wrong — most likely the server fetch failed silently
   * or the length-guard kept the placeholder-bearing cache rows.
   *
   * Logs the message ids that carry the sentinel and force-schedules
   * a refetch. After two failed refetch attempts, gives up to avoid
   * an infinite loop.
   */
  const placeholderRefetchAttemptsRef = useRef(0)
  useEffect(() => {
    const stale = messages.filter(
      (m) =>
        m.id !== 'greeting' &&
        Array.isArray(m.content) &&
        m.content.some(
          (p) => p.type === 'image_url' && p.image_url.url === '__cached_image__',
        ),
    )
    if (stale.length === 0) {
      placeholderRefetchAttemptsRef.current = 0
      return
    }
    if (placeholderRefetchAttemptsRef.current >= 2) {
      console.warn(
        `[chat] still ${stale.length} placeholder message(s) after 2 refetch attempts — giving up to avoid a loop`,
      )
      return
    }
    placeholderRefetchAttemptsRef.current += 1
    console.warn(
      `[chat] state has ${stale.length} __cached_image__ placeholder message(s) — scheduling refetch (attempt ${placeholderRefetchAttemptsRef.current}). Ids: ${stale.map((m) => m.id).join(', ')}`,
    )
    void refetchHistorySilent()
  }, [messages, refetchHistorySilent])

  // Reset composer-focus state if the page unmounts while focused —
  // textarea blur usually fires first, but route changes can race that
  // and leave the nav hidden on Diary / Meals (#63).
  useEffect(() => {
    return () => setComposerFocused(false)
  }, [])

  // Auto-grow the textarea as the user types. The visible height is
  // capped by the textarea's CSS `max-h-[30vh]`; this effect just
  // measures the natural content height and applies it as inline
  // style so short messages don't reserve extra blank space. When
  // content exceeds 30vh, the CSS clip + textarea's own
  // `overflow-y-auto` engage and content scrolls inside the textarea
  // rather than inflating the composer (devnote #68 — previously the
  // ~168px JS cap collided with multi-paragraph messages and clipped
  // the start of the text from view).
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [input])

  // Refresh from server. Cache gives us instant paint; this keeps state in sync
  // across devices and corrects any drift. We never clobber a longer local
  // cache with a shorter server result — that would lose a recent turn that
  // didn't persist. But if the server is empty AND our cache contains any
  // image-placeholder messages (ghosts from a wiped conversation), we drop
  // the cache entirely so the user doesn't keep seeing fake messages.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const rows = await listChatMessages()
        if (cancelled) return
        if (rows.length === 0) {
          // Server has nothing. If our cache only has greeting + ghost messages
          // with cached_image placeholders that have no DB backing, clear it.
          setMessages((cur) => {
            const real = cur.filter((m) => m.id !== 'greeting')
            const hasGhostImages = real.some(
              (m) =>
                Array.isArray(m.content) &&
                m.content.some(
                  (p) =>
                    p.type === 'image_url' && p.image_url.url === '__cached_image__',
                ),
            )
            return hasGhostImages ? [GREETING] : cur
          })
          return
        }
        const restored = rows.map(rowToMessage)
        setMessages((cur) => {
          const localReal = cur.filter((m) => m.id !== 'greeting').length
          if (restored.length >= localReal) return restored
          console.warn(
            `[chat] keeping local history (${localReal} msgs); server has only ${restored.length}`,
          )
          return cur
        })
      } catch {
        // Restore failure is non-fatal — keep whatever we have from cache.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  /**
   * Scroll-pin tracking. We mark the user "pinned" while they're within the
   * threshold of the bottom; new messages then auto-scroll. Use a ref so the
   * scroll handler doesn't trigger renders.
   */
  const SCROLL_PIN_THRESHOLD = 96
  const isNearBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) return true
    return el.scrollHeight - el.scrollTop - el.clientHeight < SCROLL_PIN_THRESHOLD
  }, [])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior })
  }, [])

  function handleScroll() {
    pinnedToBottomRef.current = isNearBottom()
  }

  // First paint: jump to bottom without animation so the user always opens
  // on the most recent turn. Subsequent updates use the pin logic below.
  useLayoutEffect(() => {
    if (didInitialScrollRef.current) return
    didInitialScrollRef.current = true
    scrollToBottom('auto')
  }, [scrollToBottom])

  // After every render that might add height, follow if pinned. Using
  // useLayoutEffect avoids a flash where the user briefly sees the prior
  // bottom before the new message scrolls into view.
  useLayoutEffect(() => {
    if (pinnedToBottomRef.current) {
      scrollToBottom('auto')
    }
  }, [messages, pending, scrollToBottom])

  /**
   * Follow late-arriving content height growth (devnote bug #31).
   *
   * Two distinct cases the layout effect above doesn't catch:
   *   1. Server fetch lands AFTER the cache-driven first render. The new
   *      messages re-render through the layout effect, but if any have
   *      images, the <img> elements register a layout slot before the
   *      bytes finish decoding — scrollHeight grows AGAIN once they do.
   *   2. The Markdown renderer can shift line wrapping mid-paint as fonts
   *      finish loading.
   *
   * A ResizeObserver on the inner content node catches both: any time the
   * inner height changes, we re-pin to the bottom if the user hasn't
   * scrolled away.
   */
  useEffect(() => {
    const inner = scrollContentRef.current
    if (!inner || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (pinnedToBottomRef.current) scrollToBottom('auto')
    })
    ro.observe(inner)
    return () => ro.disconnect()
  }, [scrollToBottom])

  /**
   * Track the iOS soft-keyboard via visualViewport so the composer
   * stays above it (#19, #61), and reliably reset to 0 when the
   * keyboard goes away (#73).
   *
   * Formula: `--kb-h = window.innerHeight - visualViewport.height` —
   * captures the keyboard plus the iOS accessory bar (the prediction
   * strip), which shrinks vv.height but doesn't change offsetTop.
   *
   * Why focus-gated (#73): iOS sometimes settles vv.height a few dozen
   * pixels short of innerHeight after the keyboard closes, leaving a
   * residual that pads the composer with empty space above the nav.
   * When the textarea isn't focused there's no keyboard for us to
   * lift above — force kb-h=0. We also subscribe to focus changes so
   * the reset happens immediately on blur, before the next vv event
   * (some iOS versions don't fire a final vv.resize/scroll after blur).
   *
   * Listening to BOTH visualViewport.resize/scroll AND window.resize is
   * still required for the keyboard-up case: iOS Safari fires `scroll`
   * (not `resize`) on vv when the keyboard opens; desktop browsers
   * only fire window.resize.
   */
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const root = document.documentElement
    const update = () => {
      // Composer not focused → no keyboard belongs to us. Force 0
      // regardless of any vv residual (#73).
      if (!getComposerFocused()) {
        root.style.setProperty('--kb-h', '0px')
        return
      }
      const overlap = Math.max(0, window.innerHeight - vv.height)
      root.style.setProperty('--kb-h', `${Math.round(overlap)}px`)
      // Keep us pinned at the bottom while the keyboard animates in.
      if (pinnedToBottomRef.current) scrollToBottom('auto')
    }
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    // Re-run on focus changes so a blur immediately resets kb-h
    // even if iOS doesn't fire a closing vv event.
    const unsubscribe = subscribeComposerFocus(update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      unsubscribe()
      root.style.removeProperty('--kb-h')
    }
  }, [scrollToBottom])

  /** Map tool_call_id -> parsed ToolResult so EventCards can look up their result. */
  const toolResults = useMemo(() => {
    const m = new Map<string, ToolResult>()
    for (const msg of messages) {
      if (msg.role === 'tool' && msg.tool_call_id && typeof msg.content === 'string') {
        try {
          m.set(msg.tool_call_id, JSON.parse(msg.content) as ToolResult)
        } catch {
          // ignore parse errors
        }
      }
    }
    return m
  }, [messages])

  /** Interleave date/time dividers between message groups, iMessage-style.
   *  Day boundaries get a full-width rule ('day'); same-day gaps keep the
   *  subtle centered time label ('time'). */
  const items = useMemo(() => {
    type Item =
      | { kind: 'divider'; key: string; label: string; style: 'day' | 'time' }
      | { kind: 'message'; key: string; message: ChatMessage }
    const out: Item[] = []
    let prevTime: number | null = null
    for (const m of messages) {
      if (m.id === 'greeting') {
        out.push({ kind: 'message', key: m.id, message: m })
        continue
      }
      const style = dividerKind(prevTime, m.createdAt)
      if (style) {
        out.push({
          kind: 'divider',
          key: `d-${m.id}`,
          style,
          label: style === 'day' ? formatDayDivider(m.createdAt) : formatDivider(m.createdAt, prevTime),
        })
      }
      out.push({ kind: 'message', key: m.id, message: m })
      prevTime = m.createdAt
    }
    return out
  }, [messages])

  /**
   * Trim an incoming batch of files to the remaining image budget
   * (devnote #126). Returns the accepted slice + a count of how
   * many were dropped so the caller can surface a friendly note.
   * Returning a positive `dropped` count is what triggers the
   * "Attached X of Y — send these, then continue with the rest"
   * message from setUiError.
   */
  function clampToImageBudget<T>(incoming: T[], stagedCount: number): { accepted: T[]; dropped: number } {
    const remaining = Math.max(0, MAX_IMAGES_PER_SEND - stagedCount)
    if (incoming.length <= remaining) return { accepted: incoming, dropped: 0 }
    return { accepted: incoming.slice(0, remaining), dropped: incoming.length - remaining }
  }

  async function addFiles(files: FileList | File[]) {
    setUiError(null)
    const all = Array.from(files)
    const { accepted, dropped } = clampToImageBudget(all, staged.length)
    if (accepted.length === 0) {
      setUiError(
        `${MAX_IMAGES_PER_SEND}-image limit reached — send these first, then attach more.`,
        { flow: 'attach-files', stage: 'limit-reached', dropped },
      )
      return
    }
    try {
      const next = await filesToAttachments(accepted)
      if (next.length) setStaged((s) => [...s, ...next])
      if (dropped > 0) {
        setUiError(
          `Attached ${accepted.length} of ${all.length} — ${MAX_IMAGES_PER_SEND}-image limit per send. Send these, then continue with the rest.`,
          { flow: 'attach-files', stage: 'partial-accept', dropped },
        )
      }
    } catch (e) {
      setUiError(e instanceof Error ? e.message : String(e), {
        flow: 'attach-files',
        fileCount: accepted.length,
      })
    }
  }

  async function onPaste(e: React.ClipboardEvent) {
    const items = Array.from(e.clipboardData.items)
    const allFiles = items
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f)
    if (!allFiles.length) return
    e.preventDefault()
    setUiError(null)
    const { accepted, dropped } = clampToImageBudget(allFiles, staged.length)
    if (accepted.length === 0) {
      setUiError(
        `${MAX_IMAGES_PER_SEND}-image limit reached — send these first, then paste more.`,
        { flow: 'paste-image', stage: 'limit-reached', dropped },
      )
      return
    }
    try {
      const atts = await Promise.all(accepted.map(fileToAttachment))
      setStaged((s) => [...s, ...atts])
      if (dropped > 0) {
        setUiError(
          `Pasted ${accepted.length} of ${allFiles.length} — ${MAX_IMAGES_PER_SEND}-image limit per send.`,
          { flow: 'paste-image', stage: 'partial-accept', dropped },
        )
      }
    } catch (err) {
      setUiError(err instanceof Error ? err.message : String(err), {
        flow: 'paste-image',
        fileCount: accepted.length,
      })
    }
  }

  function removeStaged(id: string) {
    setStaged((s) => s.filter((a) => a.id !== id))
  }

  /**
   * Fire one chat call with a prepared content + attachments. Used
   * both for direct sends and for queue drains (#78). Manages pending
   * state, optimistic bubble, deletion-queue snapshot/clear, and
   * error surface. Throws so callers can detect failures (the drain
   * effect uses that to pause).
   *
   * `opts.silent` (devnote #134): for the synthetic "Continue."
   * auto-fires from the continuation chain. Skips the optimistic
   * user bubble so the chat thread doesn't render "Continue." (the
   * user never typed it) AND sets `continuation: true` on the
   * request so the server skips persisting that message to
   * ChatHistory. The manual Continue button does NOT pass silent —
   * that one IS a user action and persists+renders normally.
   */
  async function fireMessage(
    content: ChatMessage['content'],
    attachments: NocoAttachmentMeta[],
    opts: { silent?: boolean } = {},
  ): Promise<void> {
    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content,
      createdAt: Date.now(),
    }
    pinnedToBottomRef.current = true
    if (!opts.silent) {
      setMessages((cur) => [...cur, userMsg])
    }
    setPending(true)
    setUiError(null)
    try {
      const settings = loadSettings()
      const conversationHasImages =
        hasImages(content) || messages.some((m) => hasImages(m.content))
      const model =
        (conversationHasImages && settings.visionModel) ||
        settings.reasoningModel ||
        undefined

      // Snapshot deletion context at fire time (#62) — handles both
      // direct sends and drained-from-queue messages uniformly. A
      // deletion queued while the user was composing a queued message
      // still gets included when this fires.
      const queuedDeletions = peekDeletions()
      const userActionContext = formatDeletionsForPrompt(queuedDeletions)

      // Streamed chat call (#103). The `onPhase` callback updates the
      // live-status indicator in real time as the server narrates:
      // "Looking at your message…", "Reading today's diary…",
      // "Logging Chicken Burrito…", etc. Replaces the old #96 polling
      // approach (which broke during NocoDB throttle because the poll
      // itself depended on NocoDB).
      // #142 — fresh abort controller per turn. Stored in a ref so
      // handleStop() can fire it from outside fireMessage's closure.
      // The previous controller (if any) was already cleared in the
      // prior turn's finally — defense-in-depth: abort it here too in
      // case finally never ran (shouldn't happen, but cheap insurance).
      if (chatAbortRef.current) {
        try { chatAbortRef.current.abort() } catch { /* ignore */ }
      }
      const turnAbort = new AbortController()
      chatAbortRef.current = turnAbort

      const res = await postChatStream(
        {
          message: { role: 'user', content },
          model,
          clientNow: localIsoNow(),
          ...(userActionContext ? { userActionContext } : {}),
          ...(attachments.length ? { userMessageAttachments: attachments } : {}),
          // #134 — tell the server this is an auto-fired continuation
          // so it skips the user-message persist. Server still appends
          // body.message to fullMessages for the AI's context.
          ...(opts.silent ? { continuation: true as const } : {}),
        },
        {
          signal: turnAbort.signal,
          onPhase: (label) => {
            // #205 — a phase event means a tool just started or a
            // result just landed: the assistant is actively working.
            lastAssistantActivityRef.current = Date.now()
            setLiveStatus((cur) => (cur === label ? cur : label))
          },
          // #113 Phase 3 — progressive token rendering. Append each
          // content token to the in-progress assistant bubble so the
          // user sees the reply build live instead of one final blob.
          onToken: (text) => {
            // #205 — tokens streaming = assistant alive; keep the
            // watchdog at bay.
            lastAssistantActivityRef.current = Date.now()
            setStreamingText((cur) => cur + text)
          },
          // assistant_start fires at the BEGINNING of each AI round.
          // We reset the streaming buffer here so multi-tool turns
          // don't pile prior-round text into the next bubble. The
          // final newMessages array (which the model produced) is
          // the authoritative render once the stream ends — the
          // streaming buffer is just for the during-stream UX.
          onAssistantBoundary: (kind) => {
            // #205 — round boundary is assistant activity too.
            lastAssistantActivityRef.current = Date.now()
            if (kind === 'start') setStreamingText('')
          },
        },
      )

      // perf/model-routing-tiered — record the tier/model the server
      // routed this turn to (dev HUD; no-op in normal use).
      if (res.modelUsed) {
        setLastRouted({ model: res.modelUsed, tier: res.modelTier })
      }
      // #206 — the turn ended without a real reply (empty after a tool
      // call). The fallback bubble already tells the user; file the
      // server's reason to the bug log so we can see WHY (these used to
      // be opaque).
      if (res.turnIncompleteReason) {
        void reportError('chat turn incomplete — empty model response after tool (#206)', {
          component: 'chat',
          detail: { flow: 'chat-call', stage: 'turn-incomplete', diagnostic: res.turnIncompleteReason },
        })
      }

      if (queuedDeletions.length > 0) {
        clearDeletions(queuedDeletions.map((q) => q.entryId))
      }

      let appended: ChatMessage[] = res.newMessages.map((m) => ({
        id: uid(),
        role: m.role,
        content: m.content,
        tool_call_id: m.tool_call_id,
        tool_calls: m.tool_calls,
        createdAt: Date.now(),
      }))
      // #127/#128 — soft-watchdog handoff.
      //
      // If we have headroom in the auto-continue chain, DROP the
      // synthesised handoff bubble (the trailing assistant message)
      // and queue the next "Continue." automatically. The user
      // never sees this back-and-forth; it just looks like one long
      // operation.
      //
      // If we've already used all 5 auto-continues, KEEP the
      // bubble + flag it pendingContinuation so the renderer
      // attaches the manual Continue button as a fallback.
      const willAutoContinue =
        !!res.partialContinuation &&
        autoContinueCountRef.current < MAX_AUTO_CONTINUE
      if (res.partialContinuation) {
        if (willAutoContinue) {
          // Drop the LAST assistant message (the handoff bubble).
          for (let i = appended.length - 1; i >= 0; i--) {
            if (appended[i].role === 'assistant') {
              appended = [...appended.slice(0, i), ...appended.slice(i + 1)]
              break
            }
          }
        } else {
          // Ceiling reached — flag for manual Continue button.
          for (let i = appended.length - 1; i >= 0; i--) {
            if (appended[i].role === 'assistant') {
              appended[i].pendingContinuation = true
              break
            }
          }
        }
      }

      // Seed the Diary cache from any successful food-entry tool
      // results (devnote #106). Joe's Diary stays empty during
      // throttle storms if he's never had a successful list_entries
      // call; by feeding the cache here, every chat-side save /
      // update / delete keeps the Diary cache fresh enough to show
      // SOMETHING on the next open. Need to find the matching
      // assistant tool_call to pair each tool result with its name.
      const callNamesById = new Map<string, string>()
      for (const m of res.newMessages) {
        if (m.role === 'assistant' && m.tool_calls) {
          for (const tc of m.tool_calls) callNamesById.set(tc.id, tc.function.name)
        }
      }
      for (const m of res.newMessages) {
        if (m.role !== 'tool' || !m.tool_call_id) continue
        const toolName = callNamesById.get(m.tool_call_id)
        if (!toolName) continue
        try {
          const parsed = JSON.parse(
            typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
          ) as ToolResult
          seedCacheFromToolResult(toolName, parsed)
        } catch {
          // ignore — malformed tool result
        }
      }
      setMessages((cur) => {
        const next = res.userMessage
          ? cur.map((m) =>
              m.id === userMsg.id
                ? { ...m, content: res.userMessage!.content }
                : m,
            )
          : cur
        return [...next, ...appended]
      })
      if (res.modelError) {
        const msg = `AI failed: ${res.modelError} (your message was saved)`
        setUiError(msg, {
          flow: 'chat-call',
          stage: 'modelError',
          // perf/model-routing-tiered — the server-routed model (the
          // client no longer chooses); falls back to the client value.
          model: res.modelUsed ?? model,
          attachmentCount: attachments.length,
          // #203 — raw error behind a masked modelError, for triage.
          ...(res.modelErrorDiagnostic ? { diagnostic: res.modelErrorDiagnostic } : {}),
        })
        // #141 — hard-abort any in-flight auto-continue chain on a
        // model-side failure (402 Insufficient Credits, model 5xx,
        // rate-limit, etc). Without this, the chain's prior tick
        // value stays > 0 and the auto-continue effect re-fires
        // `Continue.` on every subsequent state toggle, producing
        // the 47-retry runaway Joe saw. Resetting tick to 0 trips
        // the effect's `if (autoContinueTick === 0) return` guard.
        autoContinueCountRef.current = 0
        setAutoContinueProgress(0)
        setAutoContinueTick(0)
        throw new Error(msg)
      }
      // #127/#128 — soft-timeout is silent (no red banner; the
      // continuation chain or ceiling button is the user-facing
      // surface). Still file the auto-bug as a distinct signal so
      // the metric stays visible in triage.
      if (res.partialContinuation) {
        // #146 — only file the auto-bug-report when this turn's
        // newMessages contains NO final assistant text response.
        // The server-side narrow in chat.ts (#146) should already
        // prevent partialContinuation from firing in the
        // "tail-is-assistant-text" case, but defense-in-depth: if
        // we DID receive one, only count it as a triage signal
        // when there's genuinely unfinished work. Otherwise the
        // DevNotes table fills with false-positive timeout
        // reports on turns that succeeded.
        const hasFinalAssistantText = res.newMessages.some(
          (m) =>
            m.role === 'assistant' &&
            typeof m.content === 'string' &&
            m.content.trim().length > 0 &&
            !(m.tool_calls && m.tool_calls.length > 0),
        )
        const chainStep = autoContinueCountRef.current + 1
        if (!hasFinalAssistantText) {
          void reportError(
            `chat soft-timeout (auto-continue ${chainStep}/${MAX_AUTO_CONTINUE}, ${res.partialContinuation.completedToolCount} tool action(s) completed)`,
            {
              component: 'chat-continuation',
              detail: {
                flow: 'chat-call',
                stage: willAutoContinue ? 'soft-timeout-auto-continue' : 'soft-timeout-ceiling',
                model,
                attachmentCount: attachments.length,
                failureCount: res.partialContinuation.completedToolCount,
              },
            },
          )
        } else {
          console.log(
            '[chat] partialContinuation arrived but AI already produced final text — skipping auto-bug-report (#146)',
          )
        }
        // #146 — same defense-in-depth: even if partialContinuation
        // came through, don't chain another Continue. when the AI
        // already gave a final text response. The auto-continue
        // would just churn ("anything else?" → "no" → done), eating
        // tokens and risking the 120s pending watchdog trip.
        if (hasFinalAssistantText) {
          console.log(
            '[chat] skipping auto-continue chain — AI already produced final text (#146)',
          )
          autoContinueCountRef.current = 0
          setAutoContinueProgress(0)
          setAutoContinueTick(0)
        } else if (willAutoContinue) {
          autoContinueCountRef.current += 1
          setAutoContinueProgress(autoContinueCountRef.current)
          // Schedule the next "Continue." once the current turn's
          // cleanup settles. The effect below picks this up.
          setAutoContinueTick((t) => t + 1)
        } else {
          // Ceiling reached. Reset counter so the user's next
          // (manual) Continue tap starts a fresh chain of 5.
          autoContinueCountRef.current = 0
          setAutoContinueProgress(0)
        }
      } else {
        // Normal completion — chain ended naturally.
        if (autoContinueCountRef.current > 0) {
          autoContinueCountRef.current = 0
          setAutoContinueProgress(0)
        }
        // #141 — also clear the tick. Otherwise a stale non-zero
        // value re-fires the auto-continue effect on subsequent
        // pending/queue toggles even though there's nothing to
        // continue.
        setAutoContinueTick(0)
      }
      if (res.persistError) {
        setUiError(`Some messages did not save: ${res.persistError}`, {
          flow: 'chat-call',
          stage: 'persistError',
          model,
        })
        // Non-fatal — don't throw; the chat went through.
      }
    } catch (e) {
      // #142 — when the user tapped Stop, postChatStream throws
      // "chat: stopped by user". Don't surface that as a red banner;
      // the act of pressing Stop is its own confirmation. The
      // chain-reset block below still runs to be safe.
      const isUserStop = e instanceof Error && e.message === 'chat: stopped by user'
      if (!error && !isUserStop) {
        // #203 — postChatStream attaches the server's raw error as a
        // `diagnostic` sidecar on the thrown Error (e.g. behind a
        // masked "unexpected response"). Forward it into the auto-bug
        // report detail; it is never shown in the banner.
        const diagnostic = (e as { diagnostic?: unknown }).diagnostic
        setUiError(e instanceof Error ? e.message : String(e), {
          flow: 'chat-call',
          stage: 'thrown',
          attachmentCount: attachments.length,
          ...(typeof diagnostic === 'string' && diagnostic ? { diagnostic } : {}),
        })
      }
      // #141 — outer catch covers transport errors, server 5xx, and
      // any modelError re-throw. In every case the auto-continue
      // chain must die: a stuck non-zero tick re-fires the effect
      // on subsequent state toggles. Belt-and-suspenders with the
      // modelError-path reset above.
      autoContinueCountRef.current = 0
      setAutoContinueProgress(0)
      setAutoContinueTick(0)
      // Optimistic-rollback safety net (#100). The user message was
      // already added to local state at the top of fireMessage. If
      // the chat call surfaced a CLIENT-side timeout / network error
      // (the message likely never reached the server), the user
      // shouldn't see a phantom bubble that wasn't persisted. For
      // server-side errors (response received) the message IS on the
      // server — leave the bubble. The refetchHistorySilent call in
      // finally reconciles either way: a stuck local-only bubble
      // gets replaced by the server's actual history once the server
      // recovers; a persisted bubble stays.
      const msg = e instanceof Error ? e.message : String(e)
      const looksLikeTransport = /timeout|network|aborted|load failed|failed to fetch/i.test(msg)
      // #142 — user-initiated Stop leaves the user's message bubble
      // alone: the server received + persisted it before we aborted,
      // and rolling back here would visually erase what the user just
      // sent. Only true transport errors (network blip, timeout where
      // the request never landed) warrant the optimistic rollback.
      if (looksLikeTransport && !isUserStop) {
        setMessages((cur) => cur.filter((m) => m.id !== userMsg.id))
      }
      throw e
    } finally {
      setPending(false)
      // #142 — release the per-turn abort controller. Anything
      // calling handleStop() after this point is a no-op (the
      // controller is gone), which is the correct semantic: the
      // turn already settled.
      chatAbortRef.current = null
      requestAnimationFrame(() => scrollToBottom('smooth'))
      // Refresh chat history silently so any image attachments in
      // earlier messages get fresh NocoDB signedUrls (#86). Joe was
      // seeing PHOTO placeholders because signed URLs expire ~2h
      // after the last list-records read; on a long session the
      // earliest messages' URLs would 403 on render. This refetch
      // keeps everything current and the cost is one cheap NocoDB
      // call per chat send.
      void refetchHistorySilent()
    }
  }

  /**
   * Pull the full ChatHistory from the server and reconcile into
   * local state. Used both by the mount effect (initial load) and
   * the post-send refresh (#86). Silent on failure — the user's
   * current send already succeeded; a stale-URL refresh failing is
   * not worth surfacing. Defined near top of component (just below
   * setMessages declaration) so the #87 placeholder-leak guard can
   * forward-reference it without TDZ shenanigans.
   */
  // refetchHistorySilent — see top-of-component declaration.

  /**
   * #142 — Manual Stop. Aborts any in-flight chat fetch and kills
   * any active auto-continue chain. Originally also dropped the
   * queue, but #142b reverted that: tapping Stop now ONLY interrupts
   * the AI's current response. Anything Joe queued while the AI was
   * thinking stays queued and drains naturally after the abort
   * propagates and pending flips back to false. Joe's spec
   * verbatim: "Stop doesn't accidentally clear queued messages."
   *
   * Exposed as a dedicated red Stop button next to (not replacing)
   * the Send button while pending=true (#142b layout). Idempotent:
   * tapping Stop twice is harmless.
   */
  function handleStop() {
    // Abort the in-flight fetch. The catch path in fireMessage
    // sees the "chat: stopped by user" sentinel error and
    // swallows the banner. The finally clears chatAbortRef and
    // sets pending=false.
    const ctl = chatAbortRef.current
    chatAbortRef.current = null
    if (ctl) {
      try { ctl.abort(new DOMException('stopped by user', 'AbortError')) } catch { /* ignore */ }
    }
    // Hard-kill any active auto-continue chain. The #141 fix
    // resets these in fireMessage's catch, but we also reset here
    // so the chain is dead the instant Stop fires — independent
    // of fireMessage's catch ordering. Without this, an in-flight
    // auto-continued turn could fire ONE MORE Continue. after the
    // abort if the catch hasn't run yet by the next render.
    autoContinueCountRef.current = 0
    setAutoContinueProgress(0)
    setAutoContinueTick(0)
    lastFiredTickRef.current = 0
    // Reset paused. If the user previously paused after a drain
    // failure, tapping Stop is a clear signal they want fresh
    // forward motion — re-enable auto-drain so any queued items
    // proceed once the abort completes.
    setPaused(false)
    // Drain ref doesn't need clearing — fireMessage's drain
    // .finally() handler runs after the abort propagates and
    // resets it itself.
    // setPending(false) is owned by fireMessage's finally — let
    // it run there so the in-flight cleanup (refetchHistorySilent,
    // scrollToBottom) still happens.
    // #142b — queued messages SURVIVE the Stop. The drain effect
    // upstream fires once pending flips false; whatever Joe
    // queued during the AI's response auto-sends as the next turn.
    // The previous version of this function emptied the queue with
    // a confirm dialog — removed because (a) you'd only Stop if
    // you wanted to interrupt the AI, not your own queued work,
    // and (b) Joe needed both Stop AND queue-tap-Send simultaneously
    // (the prior coexistence of Send-while-pending was killed when
    // Stop replaced Send; #142b restores both buttons side-by-side).
    // Surface a transient confirmation. The chip is the live status
    // line we already use for tool narration ("Reading today's
    // diary…"). Reset to empty after a beat.
    setLiveStatus('Stopped')
    setTimeout(() => {
      setLiveStatus((cur) => (cur === 'Stopped' ? null : cur))
    }, 1500)
  }

  /**
   * Send entry point. Routes to immediate fire OR queue based on
   * whether a chat call is already in flight (#78). Uploads happen
   * up-front in either path so a queued message is ready to fire
   * without further upload latency at drain time.
   */
  async function send() {
    // #128 — every user-initiated send starts a fresh auto-continue
    // chain. If the user typed something mid-chain that's how the
    // chain gets cancelled (the effect above also bails when it
    // sees a queued user message).
    autoContinueCountRef.current = 0
    setAutoContinueProgress(0)
    // #141 — reset the dedupe ref + tick so a fresh chain can fire.
    // Without resetting lastFiredTickRef the FIRST new tick (which
    // may equal a value we already fired for in the prior chain)
    // would be deduped to a no-op.
    lastFiredTickRef.current = 0
    setAutoContinueTick(0)
    // Diagnostic log (devnote #93). Joe was seeing a permanently
    // greyed-out Send button after the first message of a session.
    // Capture the state values at submit time so any future regression
    // surfaces in the console with the exact gate inputs.
    console.log(
      '[send] enter — pending=', pending,
      'isQueuing=', isQueuing,
      'drainingRef=', drainingRef.current,
      'inputTrim=', input.trim().length,
      'staged=', staged.length,
      'queue=', queue.length,
    )
    if (isQueuing) return
    if (!input.trim() && staged.length === 0) return

    // Optimistically clear composer immediately so the user can type
    // the next message while uploads run. If the upload fails we
    // restore staged below.
    const stagedSnap = staged
    const inputSnap = input
    setInput('')
    setStaged([])
    setIsQueuing(true)

    let content: ChatMessage['content']
    let attachments: NocoAttachmentMeta[]
    let failures = 0
    try {
      const settled = await Promise.allSettled(
        stagedSnap.map((a) => uploadImage(a.dataUrl)),
      )
      attachments = []
      const parts: ChatContentPart[] = []
      const text = inputSnap.trim()
      if (text) parts.push({ type: 'text', text })
      for (const result of settled) {
        if (result.status === 'fulfilled') {
          const meta = result.value
          attachments.push(meta)
          const hostedUrl = meta.signedUrl ?? meta.url
          if (hostedUrl) {
            parts.push({ type: 'image_url', image_url: { url: hostedUrl } })
          }
        } else {
          failures += 1
          console.warn('image upload failed:', result.reason)
        }
      }

      if (parts.length === 0) {
        // All-failed-and-no-text: restore composer for retry.
        setStaged(stagedSnap)
        setInput(inputSnap)
        setUiError(
          `${failures} photo${failures === 1 ? '' : 's'} failed to upload — try again.`,
          { flow: 'image-upload', stage: 'all-failed', failureCount: failures },
        )
        return
      }

      content =
        parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts
    } finally {
      // Release the upload gate as soon as the upload phase resolves
      // — NOT after the chat call (#93). Previously the finally lived
      // around the whole function including the fire-now `await
      // fireMessage(...)`, so isQueuing stayed true for the entire AI
      // reply (often 10–30s). The Send button's disabled gate is
      // (isQueuing || empty), so the user saw a permanently greyed
      // button and couldn't queue follow-ups. The gate's only real
      // job is "uploads in flight" — once attachments are uploaded,
      // composing the next message is fine regardless of pending.
      setIsQueuing(false)
    }

    if (pending || drainingRef.current) {
      // Queue mode — push onto the queue for the drain effect to
      // pick up after the in-flight call completes.
      setQueue((q) => [
        ...q,
        {
          id: uid(),
          content,
          attachments,
          preview: previewText(content),
          queuedAt: Date.now(),
        },
      ])
      if (failures > 0) {
        setUiError(
          `Queued without ${failures} photo${failures === 1 ? '' : 's'} that failed to upload.`,
          { flow: 'image-upload', stage: 'partial-queue', failureCount: failures },
        )
      }
      return
    }

    // Fire-now mode. Intentionally NOT wrapped in isQueuing — see the
    // #93 comment above.
    try {
      await fireMessage(content, attachments)
      if (failures > 0 && !error) {
        setUiError(
          `Sent without ${failures} photo${failures === 1 ? '' : 's'} that failed to upload.`,
          { flow: 'image-upload', stage: 'partial-send', failureCount: failures },
        )
      }
    } catch {
      // fireMessage already set error.
    }
  }

  /**
   * Drain the queue one message at a time. Re-runs whenever pending,
   * queue, or paused changes. drainingRef prevents double-fire while
   * fireMessage's setPending(true) is still mid-commit. Pauses on a
   * fired-from-queue failure so the user decides whether to continue
   * (#78).
   *
   * fireMessage is intentionally omitted from deps: it's recreated
   * every render (closes over messages/error) and including it would
   * make this effect re-run on every render. The guard conditions
   * (pending / drainingRef / paused / queue.length) are the real
   * gate; re-checking those on extra renders would be cheap noise.
   */
  useEffect(() => {
    if (pending || drainingRef.current || paused) return
    if (queue.length === 0) return
    const [next, ...rest] = queue
    drainingRef.current = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setQueue(rest)
    fireMessage(next.content, next.attachments)
      .catch(() => {
        // A drained message failed. Pause so the next doesn't
        // auto-fire — the AI's context may now be inconsistent and
        // the user should decide.
        setPaused(true)
      })
      .finally(() => {
        drainingRef.current = false
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, queue, paused])

  /**
   * Auto-continue effect (#128). Fires the next "Continue." once
   * the prior turn's cleanup settles (pending=false, queue empty,
   * not paused, not currently draining or uploading). The
   * autoContinueTick signal is bumped from inside fireMessage's
   * success path whenever partialContinuation arrives AND the
   * chain has room.
   *
   * Preempt-on-user-message rule: if the user typed something
   * during the in-flight Continue (their message sits in `queue`),
   * we ABANDON the auto-continue chain. The queued user message
   * takes priority — Joe explicitly asked for new sends to
   * interrupt the chain.
   */
  useEffect(() => {
    if (autoContinueTick === 0) return
    // #141 — per-tick dedupe. The effect's deps include pending /
    // queue / paused / isQueuing, so it re-runs every time any of
    // those flip. Without this guard, a still-non-zero tick re-fires
    // `Continue.` on every state change — which is exactly what
    // produced the 47-retry 402 loop on 2026-06-12 (each post-error
    // pending-toggle re-armed the next Continue). One fire per
    // discrete tick value; the success path bumps tick to trigger
    // the next one.
    if (autoContinueTick === lastFiredTickRef.current) return
    if (pending || drainingRef.current || isQueuing || paused) return
    if (queue.length > 0) {
      // User typed something mid-chain — drop the auto-continue
      // and let the queue drain handle their new message.
      autoContinueCountRef.current = 0
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAutoContinueProgress(0)
      return
    }
    lastFiredTickRef.current = autoContinueTick
    // #134 — silent fire: no optimistic user bubble, server skips
    // persistMessage. The chat thread shows continuous AI work.
    void fireMessage('Continue.', [], { silent: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoContinueTick, pending, queue, paused, isQueuing])

  /**
   * Lightweight dispatch for text-only sends triggered from inside
   * the chat surface (#127 Continue button — and a useful primitive
   * for any future inline-button affordance). Mirrors send()'s
   * fire-or-queue branch but skips the upload + composer-clearing
   * dance because the caller is supplying a final string, not a
   * staged composer state.
   */
  function dispatchTextNow(text: string) {
    if (isQueuing) return
    const trimmed = text.trim()
    if (!trimmed) return
    if (pending || drainingRef.current) {
      setQueue((q) => [
        ...q,
        {
          id: uid(),
          content: trimmed,
          attachments: [],
          preview: trimmed,
          queuedAt: Date.now(),
        },
      ])
      return
    }
    void fireMessage(trimmed, [])
  }

  // Stable onContinue for ChatItem (#153). dispatchTextNow closes over
  // per-render state (pending, isQueuing), so passing an inline arrow
  // would hand every ChatItem a fresh prop each keystroke and defeat
  // the React.memo below. The ref is re-pointed at the latest closure
  // after every render (dep-less effect — the react-hooks/refs rule
  // forbids writing it during render); the callback identity never
  // changes.
  const dispatchTextNowRef = useRef(dispatchTextNow)
  useEffect(() => {
    dispatchTextNowRef.current = dispatchTextNow
  })
  const handleContinue = useCallback(() => dispatchTextNowRef.current('Continue.'), [])

  function cancelQueued(id: string) {
    setQueue((q) => q.filter((item) => item.id !== id))
  }

  function clearQueueAndResume() {
    setQueue([])
    setPaused(false)
    setUiError(null)
  }

  function resumeQueue() {
    setPaused(false)
    setUiError(null)
  }

  /**
   * #200 — render-time belt to the auto-dismiss effect above. The
   * effect runs post-commit, so without this there's a one-frame
   * window where the stale soft-timeout banner could paint on top of
   * the freshly-rendered reply. Suppressing at render guarantees the
   * banner and a finished assistant reply never co-exist on screen.
   * Scoped to the timeout banner only (compared against the exact
   * watchdog string) so real error banners are unaffected.
   */
  const timeoutBannerSuppressed =
    error === TIMEOUT_BANNER_MESSAGE && hasVisibleAssistantReply(messages)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Chat" />
      {debugHud && lastRouted && (
        // perf/model-routing-tiered — dev HUD (only with ?debug=1).
        <div className="border-b border-slate-800/60 bg-slate-900/70 px-4 py-1 text-[10px] font-mono uppercase tracking-wide text-slate-400">
          routed: {lastRouted.tier ?? '?'} · {lastRouted.model.replace('anthropic/', '')}
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        // overscroll-contain stops scroll-chaining into the body when the
        // user reaches the top/bottom — the parent body has its own
        // overscroll-none, but iOS PWAs need the scroller to opt-in too.
        // overflow-x-hidden (#121) — belt-and-suspenders against children
        // that try to push horizontally (long URLs, wide markdown tables,
        // unwrapped code spans). Specific elements get intrinsic wrapping
        // in MarkdownImpl so content still looks right inside bubbles;
        // this catches anything else.
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-6 md:px-6"
        style={{ WebkitOverflowScrolling: 'touch' }}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Conversation"
      >
        {/* max-w-3xl on mobile preserves the existing rhythm; lg:max-w-4xl
            gives desktop a slightly wider but still-readable column
            (devnote #92). lg:gap-5 adds breathing room between
            messages on big screens. The composer below is allowed to
            grow wider — these caps only apply to the bubble column. */}
        <div ref={scrollContentRef} className="mx-auto flex max-w-3xl flex-col gap-4 lg:max-w-4xl lg:gap-5">
          {items.map((it) =>
            it.kind === 'divider' ? (
              it.style === 'day' ? (
                // Day boundary — full-width rule so a new day is unmissable
                // (the user starts each morning mid-thread, no greeting).
                <div key={it.key} role="separator" aria-label={it.label} className="flex items-center gap-3 py-2">
                  <span aria-hidden="true" className="h-px flex-1 bg-slate-800/60" />
                  <span className="text-[11px] uppercase tracking-wide text-slate-500">{it.label}</span>
                  <span aria-hidden="true" className="h-px flex-1 bg-slate-800/60" />
                </div>
              ) : (
                <div
                  key={it.key}
                  className="flex justify-center py-1 text-[11px] uppercase tracking-wide text-slate-600"
                >
                  {it.label}
                </div>
              )
            ) : (
              <ChatItem
                key={it.key}
                message={it.message}
                toolResults={toolResults}
                onOpenImages={openImages}
                onContinue={handleContinue}
              />
            ),
          )}
          {pending && streamingText.length > 0 && (
            // #113 Phase 3 — progressive assistant bubble. Renders the
            // tokens streamed from /api/chat as they arrive. When the
            // final event lands, fireMessage replaces this with the
            // canonical assistant message(s) from newMessages.
            <div className="flex flex-col items-start gap-2">
              <div className="max-w-[85%] text-sm leading-relaxed text-slate-200 lg:text-[17px] lg:leading-[1.6]">
                <Markdown text={streamingText} />
              </div>
            </div>
          )}
          {pending && (
            // Live tool-call status. liveStatus is updated by phase
            // events from the SSE stream ("Logging Chicken Burrito…",
            // "Reading today's diary…"). Falls back to "Thinking…"
            // when no tool is mid-run.
            <div className="text-xs text-slate-500" aria-live="polite">
              {(() => {
                const base = liveStatus ?? 'Thinking…'
                const ellipsis = base.endsWith('…') ? '' : '…'
                const queued = queue.length > 0 ? ` (${queue.length} more queued)` : ''
                // #128 — surface the auto-continue chain progress
                // when we're past the first turn so a long task
                // doesn't look like it's stuck on a single
                // "Thinking…". Stays muted; same line as the rest.
                // autoContinueProgress = N when we're currently in
                // the Nth auto-continue (1 = first auto-fired turn).
                // Display reads "continuation 1 of 5" up to
                // "continuation 5 of 5".
                const chain =
                  autoContinueProgress > 0
                    ? ` (continuation ${autoContinueProgress} of ${MAX_AUTO_CONTINUE})`
                    : ''
                return `${base}${ellipsis}${queued}${chain}`
              })()}
            </div>
          )}
          {error && !timeoutBannerSuppressed && (
            <div
              role="alert"
              className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300"
            >
              {/* × dismiss button (#118). The banner now persists across
                  tab switches via sessionStorage, so Joe needs an
                  explicit way to clear it once he's seen it. Pressing
                  × ALSO wipes the queue + paused state since the
                  recovery buttons inside this banner are the dedicated
                  paths for those — × is "fresh start, drop everything
                  from the failed turn." */}
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">{error}</div>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={dismissError}
                  aria-label="Dismiss error"
                  className="-mr-1 -mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-rose-400 hover:bg-rose-900/40 hover:text-rose-200"
                >
                  ×
                </button>
              </div>
              {reportedBugId != null && (
                // Passive log-entry indicator (#79). Muted italics so it
                // doesn't compete with the error itself — the goal is
                // "you don't need to screenshot this", not a celebration.
                <div className="mt-1 text-[10px] italic text-rose-400/70">
                  reported automatically · bug #{reportedBugId}
                </div>
              )}
              {paused && queue.length > 0 && (
                // Queue-paused recovery (#78): last drained message
                // failed; AI context may be inconsistent. Let the user
                // decide whether the queued messages are still safe to
                // send. Cancel wipes the queue so the AI moves on.
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={resumeQueue}
                    className="rounded-md border border-rose-700 px-2 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-900/40"
                  >
                    Send next anyway
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={clearQueueAndResume}
                    className="rounded-md border border-rose-700 px-2 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-900/40"
                  >
                    Cancel {queue.length} queued
                  </button>
                </div>
              )}
            </div>
          )}
          <div ref={bottomAnchorRef} aria-hidden="true" />
        </div>
      </div>

      <form
        // Defensive (#94). With Send now type="button" + onClick the
        // form should never actually submit, so the only way this
        // handler fires is a stray Enter press inside a field React
        // doesn't intercept (or a browser quirk). Always preventDefault
        // — a real browser form submit would post to the current URL
        // and yank us out of the SPA. Log it so a future hit shows up
        // in the console even though we now block the navigation.
        onSubmit={(e) => {
          console.log('[chat-form] onSubmit fired (blocked)')
          e.preventDefault()
        }}
        onPaste={onPaste}
        // Lift the composer above the soft keyboard on iOS PWAs. `--kb-h`
        // is set by the visualViewport effect; 0px when the keyboard is
        // closed, so this is a no-op outside that context. We do NOT add
        // safe-area-inset-bottom here — the MobileNav directly below the
        // <main> already pads for the home indicator on mobile, and on
        // desktop there is no safe area to reserve.
        style={{ paddingBottom: 'calc(0.75rem + var(--kb-h, 0px))' }}
        className="shrink-0 border-t border-slate-800/60 bg-slate-950/80 px-4 pt-3 backdrop-blur md:px-6"
      >
        {/* Composer column is allowed to grow wider than the message
            column on desktop — Joe wanted the textarea to feel
            substantial rather than thin (devnote #92). lg:max-w-[1100px]
            caps it at a comfortable reading width on ultrawides. */}
        <div className="mx-auto flex max-w-3xl flex-col gap-2 lg:max-w-[1100px]">
          {queue.length > 0 && (
            // Queue chip (#78). Lists each queued message with a
            // truncated preview and a × cancel. Sits above the
            // staged-photo strip so the user sees both their queued
            // messages and any in-progress composition.
            <ul className="-mx-1 flex flex-col gap-1 rounded-md border border-slate-800/60 bg-slate-900/40 px-2 py-1.5">
              <li className="text-[10px] uppercase tracking-wide text-slate-500">
                {queue.length} queued · will send after current reply
              </li>
              {queue.map((q, i) => (
                <li
                  key={q.id}
                  className="flex items-center gap-2 text-xs italic text-slate-400"
                >
                  <span className="font-mono text-[10px] tabular-nums text-slate-600">
                    {i + 1}.
                  </span>
                  <span className="min-w-0 flex-1 truncate">{q.preview || '(empty)'}</span>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => cancelQueued(q.id)}
                    aria-label="Cancel queued message"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          {staged.length > 0 && (
            // Single horizontal scroll-row instead of flex-wrap (#68).
            // With 10+ photos the wrapping grid was eating two or three
            // rows of vertical space, pushing the textarea down and
            // making it look clipped. Horizontal-scroll keeps the
            // composer's vertical footprint tiny regardless of how
            // many images are attached.
            //
            // pb-1 + pt-1 keep the close-button × from getting clipped
            // by the scroll container's overflow-hidden axis. -mx-1
            // nudges the strip back into alignment with the composer
            // padding so the leftmost thumbnail still lines up with
            // the AttachButton below.
            <div className="-mx-1">
              {/* #126 — quiet "(N/5)" budget hint appears once the user
                  is at least 3 photos in so they see the cap coming. */}
              {staged.length >= 3 && (
                <div className="px-1 pb-0.5 text-[10px] uppercase tracking-wide text-slate-500">
                  {staged.length}/{MAX_IMAGES_PER_SEND} images
                </div>
              )}
              <ul className="flex gap-2 overflow-x-auto px-1 py-1">
                {staged.map((a) => (
                  <li key={a.id} className="relative shrink-0">
                    <img src={a.dataUrl} alt="" className="h-16 w-16 rounded-md object-cover" />
                    <button
                      type="button"
                      // Keep textarea focus when removing a thumbnail so
                      // the keyboard doesn't flap closed mid-edit (#71).
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => removeStaged(a.id)}
                      aria-label="Remove attachment"
                      className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-xs text-slate-200 ring-1 ring-slate-700"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex items-end gap-2">
            <AttachButton
              onFiles={(f) => void addFiles(f)}
              disabled={staged.length >= MAX_IMAGES_PER_SEND}
              disabledHint={`${MAX_IMAGES_PER_SEND}-image limit per send — send these first, then attach more`}
            />
            <button
              type="button"
              // Same mousedown guard as AttachButton (#71): don't blur
              // the composer / close the keyboard before click fires.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (staged.length >= MAX_IMAGES_PER_SEND) return
                setComposerFocused(false)
                setCameraOpen(true)
              }}
              disabled={staged.length >= MAX_IMAGES_PER_SEND}
              aria-label={
                staged.length >= MAX_IMAGES_PER_SEND
                  ? 'Camera (image limit reached)'
                  : 'Open camera'
              }
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-slate-800 disabled:hover:text-slate-400"
            >
              <CameraIcon size={17} strokeWidth={1.75} />
            </button>
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                // Enter behavior (#114):
                //
                //   Desktop (hover + fine pointer):
                //     Enter           → SEND
                //     Shift+Enter     → newline
                //     Cmd/Ctrl+Enter  → SEND (still works for muscle memory)
                //
                //   Mobile/iOS (touch):
                //     Enter           → newline (default, untouched)
                //     Cmd/Ctrl+Enter  → SEND (rare external-keyboard case)
                //
                // Mobile keeps Enter=newline because Shift+Enter on a
                // soft keyboard is awkward and the Send button is the
                // canonical submit affordance.
                if (e.key !== 'Enter') return
                if (e.metaKey || e.ctrlKey) {
                  e.preventDefault()
                  void send()
                  return
                }
                if (isDesktop && !e.shiftKey) {
                  e.preventDefault()
                  void send()
                }
              }}
              onFocus={() => {
                // When the keyboard opens, the layout reflows and any prior
                // bottom-pin can drift. Re-pin and scroll on the next frame
                // so the most recent message stays visible above the
                // keyboard + accessory bar (#61).
                pinnedToBottomRef.current = true
                requestAnimationFrame(() => scrollToBottom('auto'))
                // Hide the bottom MobileNav while typing (#63) so the
                // composer sits flush above the iOS keyboard accessory
                // bar — no wasted strip of tabs between them.
                setComposerFocused(true)
              }}
              onBlur={() => {
                setComposerFocused(false)
              }}
              placeholder="What did you eat?"
              // max-h-[30vh] caps the textarea at 30% of the viewport
              // (#68). Past that height, content scrolls inside the
              // textarea (overflow-y-auto) rather than inflating the
              // composer and clipping the start of the message from
              // view. Combined with the single-row thumbnail strip,
              // the composer never eats more than ~40% of the screen
              // even with extreme content + 11+ attached photos.
              className="max-h-[30vh] flex-1 resize-none overflow-y-auto rounded-md border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 text-sm leading-6 text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
            />
            {/*
              #142b — Stop and Send COEXIST while pending. The first
              cut of #142 replaced Send with Stop, which killed Joe's
              ability to queue a follow-up while the AI was thinking.
              Now: while pending, Stop renders to the LEFT of Send
              (icon-only, square, red); Send stays in its amber
              "queue mode" tint. Idle state shows Send only.

              Layout order (reading L→R): [Stop] [Send] — natural
              parsing as "stop the current thing, then send the new
              one". Stop is icon-only (Square glyph, 44pt tap min via
              min-h/min-w + p-2.5) so the composer row doesn't get
              crowded; Send keeps its text label for affordance.
            */}
            {pending && (
              <button
                type="button"
                aria-label="Stop AI response"
                onMouseDown={(e) => {
                  // Same iOS-blur defense as Send (#71). Tapping Stop
                  // shouldn't blur the textarea — Joe might be
                  // mid-typing a follow-up.
                  console.log('[stop-tap] queue=', queue.length, 'isQueuing=', isQueuing)
                  e.preventDefault()
                }}
                onClick={() => {
                  console.log('[stop-click] firing handleStop()')
                  handleStop()
                }}
                // min-w 44 = 44pt tap target on mobile (Apple HIG).
                // Square aspect ratio + py-2.5 keeps icon centered.
                className="inline-flex h-[44px] min-w-[44px] items-center justify-center rounded-md bg-rose-600 text-white transition-colors hover:bg-rose-500"
              >
                <StopIcon size={14} strokeWidth={2.5} fill="currentColor" />
              </button>
            )}
            <button
              // type="button" not "submit" (#94). Joe reported that
              // tapping Send was occasionally navigating to /settings.
              // We could not reproduce statically, but type="submit"
              // routes the click through the browser's form-submission
              // pathway — which on a form without an `action` attribute
              // posts to the current URL. Any moment where our
              // synchronous preventDefault doesn't run (SW races,
              // exceptions in the handler, hot-reload artifacts in a
              // standalone PWA, etc.) would yank the user out of the
              // SPA. Switching to type="button" + an explicit onClick
              // eliminates that pathway entirely; send() is now the
              // ONLY thing this button does. Cmd/Ctrl+Enter on the
              // textarea calls send() directly (see onKeyDown above),
              // so we don't need the form-submit machinery anyway.
              type="button"
              // disabled gates on isQueuing (uploads in flight ONLY —
              // see #93 fix in send(); previously isQueuing wrapped
              // the entire fire-now call so the button stayed grey
              // for the whole AI reply window) and composer-empty —
              // NOT on `pending` (#78). When a chat call is in flight
              // the button stays enabled so the user can queue
              // follow-ups. Joe's spec verbatim:
              // disabled = isQueuing || (empty text AND empty staged).
              disabled={isQueuing || (!input.trim() && staged.length === 0)}
              aria-label={pending ? 'Queue follow-up message' : 'Send'}
              // preventDefault on mousedown stops the textarea from
              // blurring when the user taps Send (#71). On iOS that
              // first tap previously did "blur textarea + close
              // keyboard + show MobileNav" — the layout shift moved
              // the button mid-tap so the click missed and only the
              // SECOND tap actually fired send.
              //
              // The log records the gate-input values at the moment
              // the user tries to tap, regardless of whether the
              // button is enabled — `onMouseDown` fires even on a
              // disabled button via pointer/touch events on most
              // browsers, and we want the snapshot when Joe says
              // "it's grey". Pair this with the `[send] enter` log
              // in send() to confirm whether the click reaches the
              // handler at all (#93 follow-up diagnostic).
              onMouseDown={(e) => {
                console.log(
                  '[send-tap] pending=', pending,
                  'isQueuing=', isQueuing,
                  'inputLen=', input.trim().length,
                  'staged=', staged.length,
                  'queue=', queue.length,
                  'disabledByGate=',
                  isQueuing || (!input.trim() && staged.length === 0),
                )
                e.preventDefault()
              }}
              onClick={() => {
                console.log('[send-click] firing send()')
                void send()
              }}
              // Label stays "Send" in all states — the chip above the
              // composer is the queue indicator. Color shifts amber
              // when a chat call is in flight so the user sees that
              // tapping right now queues rather than fires (#78
              // iteration — Joe asked for color over relabel). With
              // #142b's Stop button adjacent on the left, the amber
              // tint reads as "queue-mode Send."
              className={`h-[44px] min-w-[44px] rounded-md px-4 text-sm font-medium transition-colors disabled:bg-slate-800 disabled:text-slate-500 ${
                pending
                  ? 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                  : 'bg-slate-100 text-slate-900 hover:bg-white'
              }`}
            >
              Send
            </button>
          </div>
        </div>
      </form>

      {lightbox && (
        <ImageLightbox
          images={lightbox.urls}
          startIndex={lightbox.index}
          onClose={() => setLightbox(null)}
        />
      )}

      {cameraOpen && (
        <CameraCapture
          maxShots={Math.max(0, MAX_IMAGES_PER_SEND - staged.length)}
          onUse={(files) => void addFiles(files)}
          onClose={() => setCameraOpen(false)}
        />
      )}
    </div>
  )
}

// React.memo (#153) — typing in the composer re-renders Chat on every
// keystroke; without memo the whole message list re-rendered with it.
// Props are stable across composer keystrokes: `message` objects and the
// `toolResults` Map only get new identities when `messages` changes
// (both come from useMemo over messages), and the two callbacks are
// useCallback/ref-stable. So memo skips every ChatItem during typing.
const ChatItem = memo(function ChatItem({
  message,
  toolResults,
  onOpenImages,
  onContinue,
}: {
  message: ChatMessage
  toolResults: Map<string, ToolResult>
  onOpenImages: (urls: string[], index: number) => void
  /**
   * Fires when the user taps the Continue button under a bubble
   * flagged with pendingContinuation (#127). Parent owns the
   * actual dispatch logic — this component just surfaces the
   * affordance.
   */
  onContinue: () => void
}) {
  if (message.role === 'tool') return null

  const cards = message.tool_calls?.length ? (
    <div className="flex flex-col gap-2">
      {message.tool_calls.map((tc) => {
        const r = toolResults.get(tc.id)
        if (!r) return null
        return <EventCard key={tc.id} toolName={tc.function.name} result={r} />
      })}
    </div>
  ) : null

  const hasContent =
    typeof message.content === 'string'
      ? message.content.trim().length > 0
      : Array.isArray(message.content) && message.content.length > 0

  const tooltip = message.id === 'greeting' ? undefined : fullTimestamp(message.createdAt)

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        {/* Bubble polish (devnote #92):
            - rounded-2xl + rounded-br-md gives an iMessage-style
              "tail" on the bottom-right corner — visually anchors
              the bubble to the right (sender) side.
            - Slightly larger padding (px-4 py-2.5) for breathing room,
              especially on desktop where bubbles look thin.
            - Tone: bg-slate-800 with a hairline ring for separation
              against the dark page; reads more refined than the
              flat-slate look.
            - Desktop lg:text-[15px] bumps from 14px → 15px so the
              user's text doesn't feel cramped at 1080p+. Mobile
              stays at the comfortable 14px. */}
        <div
          className="max-w-[85%] rounded-2xl rounded-br-md bg-slate-800 px-4 py-2.5 text-sm leading-relaxed text-slate-100 ring-1 ring-slate-700/40 lg:text-[15px]"
          title={tooltip}
        >
          <MessageBody content={message.content} role="user" onOpenImages={onOpenImages} />
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-start gap-2">
      {cards}
      {hasContent && (
        <div
          className="max-w-[85%] text-sm leading-relaxed text-slate-200 lg:text-[17px] lg:leading-[1.6]"
          title={tooltip}
        >
          <MessageBody content={message.content} role="assistant" onOpenImages={onOpenImages} />
        </div>
      )}
      {message.pendingContinuation && (
        // #127 — soft-timeout handoff. The bubble above already
        // explains what's left; this button is the one-tap shortcut.
        // The user can also type "continue" / "go on" / "do the rest"
        // and BASE_SYSTEM's TIME BUDGET section handles either path.
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onContinue}
          className="rounded-md border border-sky-700/70 bg-sky-950/40 px-3 py-1.5 text-xs font-medium text-sky-200 hover:border-sky-500 hover:bg-sky-900/50"
        >
          Continue →
        </button>
      )}
    </div>
  )
})

function fullTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  return new Date(ms).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function MessageBody({
  content,
  role,
  onOpenImages,
}: {
  content: ChatMessage['content']
  role: 'user' | 'assistant'
  onOpenImages: (urls: string[], index: number) => void
}) {
  if (content == null) return null
  if (typeof content === 'string') {
    return role === 'assistant' ? (
      <Markdown text={content} />
    ) : (
      <span className="whitespace-pre-wrap">{content}</span>
    )
  }
  // Group consecutive image_url parts into a single visual block so they
  // render as a condensed grid (devnote #36) instead of a tall stack of
  // full-size thumbnails. Text parts stay one-per-block.
  type Block =
    | { kind: 'text'; text: string }
    | { kind: 'images'; urls: string[] }
  const blocks: Block[] = []
  let current: string[] = []
  for (const p of content) {
    if (p.type === 'image_url') {
      current.push(p.image_url.url)
    } else {
      if (current.length) {
        blocks.push({ kind: 'images', urls: current })
        current = []
      }
      blocks.push({ kind: 'text', text: p.text })
    }
  }
  if (current.length) blocks.push({ kind: 'images', urls: current })

  return (
    <div className="flex flex-col gap-2">
      {blocks.map((b, i) =>
        b.kind === 'text' ? (
          role === 'assistant' ? (
            <Markdown key={i} text={b.text} />
          ) : (
            <span key={i} className="whitespace-pre-wrap">{b.text}</span>
          )
        ) : (
          <ChatImageGrid key={i} urls={b.urls} onOpenImages={onOpenImages} />
        ),
      )}
    </div>
  )
}

/**
 * Condensed multi-image renderer for a chat bubble (devnote #36).
 *
 * Layouts (sized so a message's images never exceed ~40vh of the viewport):
 *  - 1 image:  single full-size thumbnail, same look the chat had before.
 *  - 2 images: side-by-side row.
 *  - 3 images: 3-up row, slightly smaller tiles.
 *  - 4 images: 2x2 grid.
 *  - 5+:       2x2 grid where the 4th tile shows a "+N" overlay summarising
 *              the rest. Tap any tile to open the lightbox at that index;
 *              lightbox paginates through the whole group.
 *
 * Each tile uses ChatImage so the broken-URL fallback (#33) and the
 * cached-placeholder behaviour are preserved.
 */
function ChatImageGrid({
  urls,
  onOpenImages,
}: {
  urls: string[]
  onOpenImages: (urls: string[], index: number) => void
}) {
  const count = urls.length
  if (count === 0) return null
  if (count === 1) {
    return <ChatImage url={urls[0]} onClick={() => onOpenImages(urls, 0)} size="lg" />
  }
  if (count === 2) {
    return (
      <div className="flex gap-1.5">
        {urls.map((u, i) => (
          <ChatImage key={i} url={u} onClick={() => onOpenImages(urls, i)} size="md" />
        ))}
      </div>
    )
  }
  if (count === 3) {
    return (
      <div className="flex gap-1.5">
        {urls.map((u, i) => (
          <ChatImage key={i} url={u} onClick={() => onOpenImages(urls, i)} size="sm" />
        ))}
      </div>
    )
  }
  // 4+ images → 2x2 grid. The 4th tile carries a "+N" overlay when there
  // are extras hidden behind it.
  const visible = urls.slice(0, 4)
  const extra = count - 4
  return (
    <div className="grid w-fit grid-cols-2 gap-1.5">
      {visible.map((u, i) => (
        <ChatImage
          key={i}
          url={u}
          onClick={() => onOpenImages(urls, i)}
          size="sm"
          overlay={i === 3 && extra > 0 ? `+${extra}` : undefined}
        />
      ))}
    </div>
  )
}

/**
 * Single chat-image tile.
 *
 *  - Falls back to the "photo" placeholder for `__cached_image__` URLs and
 *    to "unavailable" when the <img> errors (devnote #33 — NocoDB
 *    signedUrls expire and a stale cache renders broken).
 *  - `overlay` paints a translucent caption (e.g. "+3") on top of the
 *    thumbnail; used by the multi-image grid to summarise hidden images.
 */
function ChatImage({
  url,
  onClick,
  size,
  overlay,
}: {
  url: string
  onClick: () => void
  size: 'lg' | 'md' | 'sm'
  overlay?: string
}) {
  const [broken, setBroken] = useState(false)
  // Reset the broken flag whenever the URL changes. ChatImageGrid keys tiles
  // by index, so a re-render that swaps a stale URL for a fresh server-signed
  // one reuses this component instance — without this reset, a single
  // transient load error (or a briefly-expired URL) would latch "unavailable"
  // permanently even after a working URL arrives (photo-regression fix).
  useEffect(() => {
    setBroken(false)
  }, [url])
  const isPlaceholder = url === '__cached_image__' || broken
  // Tile sizing — picked so a 2x2 grid stays well under ~40vh on phones.
  const sizeClass =
    size === 'lg' ? 'h-28 w-28' : size === 'md' ? 'h-24 w-24' : 'h-20 w-20'
  if (isPlaceholder) {
    return (
      <div
        className={`flex ${sizeClass} items-center justify-center rounded-md border border-slate-700 bg-slate-800/40 text-[10px] uppercase tracking-wide text-slate-500`}
        aria-label={broken ? 'Image unavailable' : 'Photo placeholder'}
      >
        {broken ? 'unavailable' : 'photo'}
      </div>
    )
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={overlay ? `Open image (${overlay} more)` : 'Open image'}
      className={`relative block ${sizeClass} overflow-hidden rounded-md ring-1 ring-slate-700 transition-opacity hover:opacity-90`}
    >
      <img
        src={url}
        alt=""
        loading="lazy"
        onError={() => {
          // Diagnostic for #86 — phantom placeholders. NocoDB signed
          // URLs expire after ~2h; expired URLs 403 here and we fall
          // back to the "unavailable" placeholder. Logging the URL
          // (truncated so the query-string doesn't dominate devtools)
          // makes the cause obvious next time Joe screenshots.
          const trimmed = url.length > 120 ? url.slice(0, 120) + '…' : url
          console.warn(`[ChatImage] img failed to load (#86):`, trimmed)
          setBroken(true)
        }}
        className="h-full w-full object-cover"
      />
      {overlay && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55 text-base font-semibold text-slate-100">
          {overlay}
        </span>
      )}
    </button>
  )
}

