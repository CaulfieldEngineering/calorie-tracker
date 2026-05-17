import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ChatContentPart,
  ChatHistoryRow,
  ChatMessage,
  ChatRole,
  ToolCall,
  ToolResult,
} from '../lib/types'
import { listChatMessages, postChat, uploadImage } from '../lib/api'
import type { NocoAttachmentMeta } from '../lib/types'
import { loadSettings } from '../lib/settings'
import { localIsoNow } from '../lib/time'
import {
  clearDeletions,
  formatDeletionsForPrompt,
  peekDeletions,
} from '../lib/deletion-queue'
import { getComposerFocused, setComposerFocused, subscribeComposerFocus } from '../lib/composer-focus'
import { fileToAttachment, filesToAttachments, type ImageAttachment } from '../lib/images'
import { AttachButton } from '../components/AttachButton'
import { EventCard } from '../components/EventCard'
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
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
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

  /** Interleave date/time dividers between message groups, iMessage-style. */
  const items = useMemo(() => {
    type Item =
      | { kind: 'divider'; key: string; label: string }
      | { kind: 'message'; key: string; message: ChatMessage }
    const out: Item[] = []
    let prevTime: number | null = null
    for (const m of messages) {
      if (m.id === 'greeting') {
        out.push({ kind: 'message', key: m.id, message: m })
        continue
      }
      if (shouldShowDivider(prevTime, m.createdAt)) {
        out.push({
          kind: 'divider',
          key: `d-${m.id}`,
          label: formatDivider(m.createdAt, prevTime),
        })
      }
      out.push({ kind: 'message', key: m.id, message: m })
      prevTime = m.createdAt
    }
    return out
  }, [messages])

  async function addFiles(files: FileList | File[]) {
    setError(null)
    try {
      const next = await filesToAttachments(files)
      if (next.length) setStaged((s) => [...s, ...next])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function onPaste(e: React.ClipboardEvent) {
    const items = Array.from(e.clipboardData.items)
    const files = items
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f)
    if (!files.length) return
    e.preventDefault()
    setError(null)
    try {
      const atts = await Promise.all(files.map(fileToAttachment))
      setStaged((s) => [...s, ...atts])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  function removeStaged(id: string) {
    setStaged((s) => s.filter((a) => a.id !== id))
  }

  async function send() {
    if (pending) return
    if (!input.trim() && staged.length === 0) return

    // Capture the staged set before clearing so the upload step below
    // operates on a stable snapshot — any new image staged mid-send
    // ships on the next message, not this one.
    const stagedNow = staged
    // Optimistic user message: render with the in-memory data URLs so
    // the user sees their photos immediately. After the upload
    // completes we swap to hosted URLs for memory efficiency.
    const optimisticParts: ChatContentPart[] = []
    if (input.trim()) optimisticParts.push({ type: 'text', text: input.trim() })
    for (const a of stagedNow) {
      optimisticParts.push({ type: 'image_url', image_url: { url: a.dataUrl } })
    }
    const optimisticContent: ChatMessage['content'] =
      optimisticParts.length === 1 && optimisticParts[0].type === 'text'
        ? optimisticParts[0].text
        : optimisticParts
    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: optimisticContent,
      createdAt: Date.now(),
    }
    // Sending always re-pins to the bottom — the user just acted.
    pinnedToBottomRef.current = true
    setMessages((cur) => [...cur, userMsg])
    setInput('')
    setStaged([])
    setPending(true)
    setError(null)

    try {
      // Pre-upload step (devnotes #67, #72). Each staged image goes
      // through /api/upload-images so each request stays well under
      // Vercel's ~4.5 MB function-payload limit. We fan all uploads
      // out in PARALLEL via Promise.allSettled so that:
      //   1. A single failed upload doesn't abort the whole send —
      //      we still ship the chat message with whatever DID upload
      //      and surface a non-fatal warning ("X photos failed").
      //   2. Multi-photo sends complete in roughly one upload's
      //      latency instead of N — on iOS LTE the previous
      //      sequential await chain took ~10s for 11 photos.
      // Server's nocoFetch has retry-with-backoff for 429s so
      // parallel bursts don't actually fail the rate limiter; they
      // just add a few hundred ms to the slowest request.
      const settled = await Promise.allSettled(
        stagedNow.map((a) => uploadImage(a.dataUrl)),
      )
      const userMessageAttachments: NocoAttachmentMeta[] = []
      const uploadedParts: ChatContentPart[] = []
      if (input.trim()) uploadedParts.push({ type: 'text', text: input.trim() })
      let uploadFailures = 0
      for (const result of settled) {
        if (result.status === 'fulfilled') {
          const meta = result.value
          userMessageAttachments.push(meta)
          const hostedUrl = meta.signedUrl ?? meta.url
          if (hostedUrl) {
            uploadedParts.push({ type: 'image_url', image_url: { url: hostedUrl } })
          }
        } else {
          uploadFailures += 1
          console.warn('image upload failed:', result.reason)
        }
      }

      // All-failed-and-no-text guard: nothing to send. Restore the
      // staged set so the user can retry without re-attaching, drop
      // the optimistic bubble, and surface a clear error.
      if (uploadedParts.length === 0) {
        setMessages((cur) => cur.filter((m) => m.id !== userMsg.id))
        setStaged(stagedNow)
        setError(
          `${uploadFailures} photo${uploadFailures === 1 ? '' : 's'} failed to upload — try again.`,
        )
        setPending(false)
        return
      }

      const sentContent: ChatMessage['content'] =
        uploadedParts.length === 1 && uploadedParts[0].type === 'text'
          ? uploadedParts[0].text
          : uploadedParts
      // Swap the optimistic user message to hosted-URL form before the
      // chat call, so the on-screen bubble matches the wire payload
      // and the data URLs can be GC'd. Failed uploads disappear from
      // the bubble at this point — the warning below tells the user
      // the message went without them.
      setMessages((cur) =>
        cur.map((m) => (m.id === userMsg.id ? { ...m, content: sentContent } : m)),
      )

      const settings = loadSettings()
      const conversationHasImages = hasImages(sentContent) || messages.some((m) => hasImages(m.content))
      const model =
        (conversationHasImages && settings.visionModel) ||
        settings.reasoningModel ||
        undefined

      // Snapshot any queued manual-deletion context (devnote #62). We
      // peek (don't clear yet) so a network failure leaves the queue
      // intact for the next attempt; clearDeletions runs only after the
      // server returns. The deletedAt timestamps act as stable IDs so
      // any deletions queued WHILE the request is in flight aren't
      // accidentally dropped.
      const queuedDeletions = peekDeletions()
      const userActionContext = formatDeletionsForPrompt(queuedDeletions)

      const res = await postChat({
        message: { role: 'user', content: sentContent },
        model,
        // Local wall-clock + offset, so server-side date math reflects the
        // user's actual day (see src/lib/time.ts for the TZ contract).
        clientNow: localIsoNow(),
        ...(userActionContext ? { userActionContext } : {}),
        ...(userMessageAttachments.length ? { userMessageAttachments } : {}),
      })

      if (queuedDeletions.length > 0) {
        clearDeletions(queuedDeletions.map((q) => q.deletedAt))
      }

      const appended: ChatMessage[] = res.newMessages.map((m) => ({
        id: uid(),
        role: m.role,
        content: m.content,
        tool_call_id: m.tool_call_id,
        tool_calls: m.tool_calls,
        createdAt: Date.now(),
      }))
      setMessages((cur) => {
        // If the server swapped our data URLs for hosted URLs, replace the
        // user message we just rendered so memory stays lean.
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
        setError(`AI failed: ${res.modelError} (your message was saved)`)
      } else if (res.persistError) {
        setError(`Some messages did not save: ${res.persistError}`)
      } else if (uploadFailures > 0) {
        // Non-fatal: chat call succeeded, message is in the log, just
        // some photos didn't make it (#72). Worded so the user knows
        // they don't need to retry the whole message.
        setError(
          `Sent without ${uploadFailures} photo${uploadFailures === 1 ? '' : 's'} that failed to upload.`,
        )
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(false)
      // Smooth scroll AFTER the new messages are committed to the DOM. The
      // useLayoutEffect handles the auto-scroll for typical "pinned" cases;
      // this animation is purely cosmetic for the user-initiated send.
      requestAnimationFrame(() => scrollToBottom('smooth'))
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Chat" />

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        // overscroll-contain stops scroll-chaining into the body when the
        // user reaches the top/bottom — the parent body has its own
        // overscroll-none, but iOS PWAs need the scroller to opt-in too.
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6 md:px-6"
        style={{ WebkitOverflowScrolling: 'touch' }}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Conversation"
      >
        <div ref={scrollContentRef} className="mx-auto flex max-w-3xl flex-col gap-4">
          {items.map((it) =>
            it.kind === 'divider' ? (
              <div
                key={it.key}
                className="flex justify-center py-1 text-[11px] uppercase tracking-wide text-slate-600"
              >
                {it.label}
              </div>
            ) : (
              <ChatItem
                key={it.key}
                message={it.message}
                toolResults={toolResults}
                onOpenImages={openImages}
              />
            ),
          )}
          {pending && (
            <div className="text-xs text-slate-500" aria-live="polite">
              Thinking…
            </div>
          )}
          {error && (
            <div
              role="alert"
              className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300"
            >
              {error}
            </div>
          )}
          <div ref={bottomAnchorRef} aria-hidden="true" />
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void send()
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
        <div className="mx-auto flex max-w-3xl flex-col gap-2">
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
            <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 py-1">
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
          )}
          <div className="flex items-end gap-2">
            <AttachButton onFiles={(f) => void addFiles(f)} />
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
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
            <button
              type="submit"
              disabled={pending || (!input.trim() && staged.length === 0)}
              // preventDefault on mousedown stops the textarea from
              // blurring when the user taps Send (#71). On iOS that
              // first tap previously did "blur textarea + close
              // keyboard + show MobileNav" — the layout shift moved
              // the button mid-tap so the click missed and only the
              // SECOND tap actually fired send. Keeping focus on the
              // textarea preserves the current layout long enough for
              // the click to land. The button still receives the click
              // event normally.
              onMouseDown={(e) => e.preventDefault()}
              className="rounded-md bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-900 hover:bg-white disabled:bg-slate-800 disabled:text-slate-500"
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
    </div>
  )
}

function ChatItem({
  message,
  toolResults,
  onOpenImages,
}: {
  message: ChatMessage
  toolResults: Map<string, ToolResult>
  onOpenImages: (urls: string[], index: number) => void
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
        <div
          className="max-w-[85%] rounded-lg bg-slate-800 px-3.5 py-2 text-sm leading-relaxed text-slate-100"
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
          className="max-w-[85%] text-sm leading-relaxed text-slate-200"
          title={tooltip}
        >
          <MessageBody content={message.content} role="assistant" onOpenImages={onOpenImages} />
        </div>
      )}
    </div>
  )
}

// Gap threshold for same-day dividers (#75). Bumped from 15 min →
// 1 hour because the previous threshold rendered dividers between
// every short pause in a chat session, which the user read as visual
// noise. An hour matches iMessage / Instagram DM behavior — only
// surface a divider when there's a meaningful break.
const SAME_BUCKET_MS = 60 * 60 * 1000

function shouldShowDivider(prev: number | null, curr: number): boolean {
  if (prev == null) return true
  if (!Number.isFinite(curr) || curr <= 0) return false
  if (!Number.isFinite(prev) || prev <= 0) return true
  // Day boundary
  if (new Date(prev).toDateString() !== new Date(curr).toDateString()) return true
  // Significant gap within the same day
  return curr - prev > SAME_BUCKET_MS
}

/**
 * Render a date/time divider label (#75).
 *
 *  - First divider of the session (prev == null) → ALWAYS absolute
 *    "May 10, 2026 · 3:47 PM" so the user has a hard time anchor when
 *    loading a stale chat.
 *  - New day (prev exists, different date): relative for the last
 *    week (Today / Yesterday / weekday), absolute beyond ("May 10,
 *    2026" — includes year so a six-month-old chat doesn't read as
 *    ambiguous).
 *  - Same day, gap above threshold → time only ("3:47 PM").
 */
function formatDivider(curr: number, prev: number | null): string {
  const d = new Date(curr)
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const today = new Date()
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

  // First-ever divider in this render pass → always absolute, no
  // relative shortcuts. The user is anchoring time, not skimming.
  if (prev == null) {
    const ds = d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
    return `${ds} · ${time}`
  }

  const isNewDay = !sameDay(new Date(prev), d)
  if (isNewDay) {
    if (sameDay(d, today)) return `Today ${time}`
    const yesterday = new Date(today)
    yesterday.setDate(today.getDate() - 1)
    if (sameDay(d, yesterday)) return `Yesterday ${time}`
    const ageDays = Math.floor((today.getTime() - d.getTime()) / 86400000)
    if (ageDays < 7) {
      const wd = d.toLocaleDateString(undefined, { weekday: 'long' })
      return `${wd} ${time}`
    }
    // Beyond a week → include the year. "May 10" alone reads as the
    // current year, which is misleading for an older chat.
    const ds = d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
    return `${ds} ${time}`
  }
  // Same day, just a gap → show time only
  return time
}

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
        onError={() => setBroken(true)}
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

