import { useRef, useState } from 'react'
import type { ChatMessage } from '../lib/types'
import { postChat } from '../lib/api'
import { loadSettings } from '../lib/settings'

function uid() {
  return Math.random().toString(36).slice(2, 10)
}

export function ChatPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: uid(),
      role: 'assistant',
      content:
        "Hey — what did you eat? Send a photo, a label, or just describe it. I'll figure out the calories.",
      createdAt: Date.now(),
    },
  ])
  const [input, setInput] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  async function send() {
    if (!input.trim() || pending) return
    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: input.trim(),
      createdAt: Date.now(),
    }
    const next = [...messages, userMsg]
    setMessages(next)
    setInput('')
    setPending(true)
    setError(null)

    try {
      const { reasoningModel } = loadSettings()
      const res = await postChat({
        messages: next.map((m) => ({ role: m.role, content: m.content })),
        model: reasoningModel || undefined,
      })
      setMessages((cur) => [
        ...cur,
        {
          id: uid(),
          role: 'assistant',
          content: res.message.content,
          createdAt: Date.now(),
        },
      ])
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
      <header className="safe-top border-b border-slate-800 bg-slate-950/80 px-4 py-3 backdrop-blur">
        <h1 className="text-base font-semibold">Chat</h1>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-4">
        <ul className="mx-auto flex max-w-2xl flex-col gap-3">
          {messages.map((m) => (
            <li
              key={m.id}
              className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                  m.role === 'user'
                    ? 'bg-sky-600 text-white'
                    : 'bg-slate-800 text-slate-100'
                }`}
              >
                {typeof m.content === 'string'
                  ? m.content
                  : m.content.map((p, i) =>
                      p.type === 'text' ? (
                        <span key={i}>{p.text}</span>
                      ) : (
                        <img key={i} src={p.image_url.url} alt="" className="mt-1 rounded-lg" />
                      )
                    )}
              </div>
            </li>
          ))}
          {pending && (
            <li className="flex justify-start">
              <div className="rounded-2xl bg-slate-800 px-4 py-2.5 text-sm text-slate-400">
                thinking…
              </div>
            </li>
          )}
          {error && (
            <li className="rounded-lg bg-red-950 px-3 py-2 text-xs text-red-300">
              {error}
            </li>
          )}
        </ul>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
        className="border-t border-slate-800 bg-slate-950 p-3"
      >
        <div className="mx-auto flex max-w-2xl items-end gap-2">
          <textarea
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
            className="flex-1 resize-none rounded-2xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={pending || !input.trim()}
            className="rounded-2xl bg-sky-600 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-40"
          >
            Send
          </button>
        </div>
      </form>
    </div>
  )
}
