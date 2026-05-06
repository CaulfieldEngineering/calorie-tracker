import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type {
  ChatContentPart,
  ChatHistoryRow,
  ChatMessage,
  ChatRole,
  ToolCall,
  ToolResult,
} from '../lib/types'
import { listChatMessages, postChat } from '../lib/api'
import { loadSettings } from '../lib/settings'
import { fileToAttachment, filesToAttachments, type ImageAttachment } from '../lib/images'
import { AttachButton } from '../components/AttachButton'
import { EventCard } from '../components/EventCard'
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

function stripImagesForCache(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m
    return {
      ...m,
      content: m.content.map((p) => {
        if (p.type === 'image_url' && p.image_url.url.startsWith('data:')) {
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
  const [input, setInput] = useState('')
  const [staged, setStaged] = useState<ImageAttachment[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  // Persist cache on every change.
  useEffect(() => {
    writeCache({ messages })
  }, [messages])

  // Auto-grow the textarea up to ~6 lines as the user types.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`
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

    const parts: ChatContentPart[] = []
    if (input.trim()) parts.push({ type: 'text', text: input.trim() })
    for (const a of staged) parts.push({ type: 'image_url', image_url: { url: a.dataUrl } })

    const userContent: ChatMessage['content'] =
      parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts
    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: userContent,
      createdAt: Date.now(),
    }
    setMessages((cur) => [...cur, userMsg])
    setInput('')
    setStaged([])
    setPending(true)
    setError(null)

    try {
      const settings = loadSettings()
      const conversationHasImages = hasImages(userContent) || messages.some((m) => hasImages(m.content))
      const model =
        (conversationHasImages && settings.visionModel) ||
        settings.reasoningModel ||
        undefined

      const res = await postChat({
        message: { role: 'user', content: userContent },
        model,
        clientNow: new Date().toISOString(),
      })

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
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(false)
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
      })
    }
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Chat" />

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-6 md:px-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {items.map((it) =>
            it.kind === 'divider' ? (
              <div
                key={it.key}
                className="flex justify-center py-1 text-[11px] uppercase tracking-wide text-slate-600"
              >
                {it.label}
              </div>
            ) : (
              <ChatItem key={it.key} message={it.message} toolResults={toolResults} />
            ),
          )}
          {pending && <div className="text-xs text-slate-500">Thinking…</div>}
          {error && (
            <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
        onPaste={onPaste}
        className="border-t border-slate-800/60 bg-slate-950/80 px-4 py-3 backdrop-blur md:px-6"
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-2">
          {staged.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {staged.map((a) => (
                <li key={a.id} className="relative">
                  <img src={a.dataUrl} alt="" className="h-16 w-16 rounded-md object-cover" />
                  <button
                    type="button"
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
              placeholder="What did you eat?"
              className="flex-1 resize-none overflow-y-auto rounded-md border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 text-sm leading-6 text-slate-100 placeholder:text-slate-600 focus:border-slate-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={pending || (!input.trim() && staged.length === 0)}
              className="rounded-md bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-900 hover:bg-white disabled:bg-slate-800 disabled:text-slate-500"
            >
              Send
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}

function ChatItem({
  message,
  toolResults,
}: {
  message: ChatMessage
  toolResults: Map<string, ToolResult>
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
          <MessageBody content={message.content} role="user" />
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
          <MessageBody content={message.content} role="assistant" />
        </div>
      )}
    </div>
  )
}

const SAME_BUCKET_MS = 15 * 60 * 1000 // 15 minutes

function shouldShowDivider(prev: number | null, curr: number): boolean {
  if (prev == null) return true
  if (!Number.isFinite(curr) || curr <= 0) return false
  if (!Number.isFinite(prev) || prev <= 0) return true
  // Day boundary
  if (new Date(prev).toDateString() !== new Date(curr).toDateString()) return true
  // Significant gap within the same day
  return curr - prev > SAME_BUCKET_MS
}

function formatDivider(curr: number, prev: number | null): string {
  const d = new Date(curr)
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const today = new Date()
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

  // First message OR new day → include the date prefix
  const isNewDay = prev == null || !sameDay(new Date(prev), d)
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
    const ds = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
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
}: {
  content: ChatMessage['content']
  role: 'user' | 'assistant'
}) {
  if (content == null) return null
  if (typeof content === 'string') {
    return role === 'assistant' ? (
      <Markdown text={content} />
    ) : (
      <span className="whitespace-pre-wrap">{content}</span>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {content.map((p, i) =>
        p.type === 'text' ? (
          role === 'assistant' ? (
            <Markdown key={i} text={p.text} />
          ) : (
            <span key={i} className="whitespace-pre-wrap">{p.text}</span>
          )
        ) : p.image_url.url === '__cached_image__' ? (
          <div
            key={i}
            className="flex h-20 w-20 items-center justify-center rounded-md border border-slate-700 bg-slate-800/40 text-[10px] uppercase tracking-wide text-slate-500"
          >
            photo
          </div>
        ) : (
          <a
            key={i}
            href={p.image_url.url}
            target="_blank"
            rel="noreferrer"
            className="block h-28 w-28 overflow-hidden rounded-md ring-1 ring-slate-700 transition-opacity hover:opacity-90"
            title="Open full size"
          >
            <img
              src={p.image_url.url}
              alt=""
              loading="lazy"
              className="h-full w-full object-cover"
            />
          </a>
        ),
      )}
    </div>
  )
}

function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p className="my-1 first:mt-0 last:mb-0">{children}</p>,
          ul: ({ children }) => <ul className="my-1 ml-4 list-disc">{children}</ul>,
          ol: ({ children }) => <ol className="my-1 ml-4 list-decimal">{children}</ol>,
          li: ({ children }) => <li className="my-0.5">{children}</li>,
          strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          h1: ({ children }) => <h3 className="my-1 text-base font-semibold">{children}</h3>,
          h2: ({ children }) => <h3 className="my-1 text-base font-semibold">{children}</h3>,
          h3: ({ children }) => <h3 className="my-1 text-sm font-semibold">{children}</h3>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer" className="text-sky-400 underline">
              {children}
            </a>
          ),
          code: ({ children }) => (
            <code className="rounded bg-slate-700 px-1 py-0.5 text-[0.85em]">{children}</code>
          ),
          pre: ({ children }) => (
            <pre className="my-1 overflow-x-auto rounded-lg bg-slate-950 p-2 text-xs">{children}</pre>
          ),
          hr: () => <hr className="my-2 border-slate-700" />,
          blockquote: ({ children }) => (
            <blockquote className="my-1 border-l-2 border-slate-600 pl-2 text-slate-300">
              {children}
            </blockquote>
          ),
          table: ({ children }) => <table className="my-1 border-collapse text-xs">{children}</table>,
          th: ({ children }) => (
            <th className="border border-slate-700 px-2 py-1 text-left">{children}</th>
          ),
          td: ({ children }) => <td className="border border-slate-700 px-2 py-1">{children}</td>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}
