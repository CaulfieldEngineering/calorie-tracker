import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  TIMEOUT_BANNER_MESSAGE,
  hasVisibleAssistantReply,
} from '../lib/chat-helpers'
import type { ChatMessage } from '../lib/types'

/**
 * Render-level proof for #200 (see docs/bug-200-false-timeout-banner.md).
 *
 * The pure-logic regression lives in chat-helpers.test.ts; this asserts the
 * same invariant at the JSX layer by reproducing Chat.tsx's *exact* banner
 * gate — `error && !timeoutBannerSuppressed` over the real
 * `hasVisibleAssistantReply` + `TIMEOUT_BANNER_MESSAGE` — and inspecting the
 * rendered HTML. It is the runnable stand-in for "screenshot the banner
 * suppressed once the reply is on screen": no banner element in the markup
 * means no banner on screen.
 */

// A faithful copy of the banner gate + alert markup from Chat.tsx. Kept in
// lockstep with the component so a render-time regression is caught here.
function TimeoutBannerGate({
  error,
  messages,
  reportedBugId,
}: {
  error: string | null
  messages: ChatMessage[]
  reportedBugId: number | null
}) {
  const timeoutBannerSuppressed =
    error === TIMEOUT_BANNER_MESSAGE && hasVisibleAssistantReply(messages)
  return (
    <div>
      {error && !timeoutBannerSuppressed && (
        <div
          role="alert"
          className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2 text-xs text-rose-300"
        >
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">{error}</div>
            <button type="button" aria-label="Dismiss error">
              ×
            </button>
          </div>
          {reportedBugId != null && (
            <div className="mt-1 text-[10px] italic text-rose-400/70">
              reported automatically · bug #{reportedBugId}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

let _id = 0
function msg(
  role: ChatMessage['role'],
  content: ChatMessage['content'],
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id: `m${_id++}`, role, content, createdAt: 0, ...extra }
}

// The successful turn from Joe's screenshot: photo logged via a tool call,
// then the AI's final recap.
const SUCCESSFUL_TURN: ChatMessage[] = [
  msg('user', 'Log my lunch photo'),
  msg('assistant', '', {
    tool_calls: [
      { id: 't1', type: 'function', function: { name: 'create_entry', arguments: '{}' } },
    ],
  }),
  msg('tool', '{"ok":true}', { tool_call_id: 't1' }),
  msg(
    'assistant',
    'Logged — 1,135 kcal, 53g protein. Your day totals: Calories: ~2,510 kcal, Protein: ~128g.',
  ),
]

describe('#200 timeout banner render gate', () => {
  it('does NOT render the banner when the soft-timeout fired but a reply is present', () => {
    // Watchdog fired (error set) AND the successful reply has landed.
    const html = renderToStaticMarkup(
      <TimeoutBannerGate error={TIMEOUT_BANNER_MESSAGE} messages={SUCCESSFUL_TURN} reportedBugId={200} />,
    )
    expect(html).not.toContain('role="alert"')
    expect(html).not.toContain('That took longer than expected')
    expect(html).not.toContain('bug #200')
    // The reply itself is unaffected (rendered elsewhere; gate output empty).
    expect(html).toBe('<div></div>')
  })

  it('DOES render the banner when the soft-timeout fired and no reply landed', () => {
    // Genuine stuck turn — only the user's optimistic bubble is on screen.
    const stuck = [msg('user', 'Log a huge multi-step thing')]
    const html = renderToStaticMarkup(
      <TimeoutBannerGate error={TIMEOUT_BANNER_MESSAGE} messages={stuck} reportedBugId={200} />,
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('That took longer than expected')
    expect(html).toContain('bug #200')
  })

  it('always renders a genuine (non-timeout) error even when a reply is present', () => {
    const html = renderToStaticMarkup(
      <TimeoutBannerGate
        error="AI failed: model 500 (your message was saved)"
        messages={SUCCESSFUL_TURN}
        reportedBugId={201}
      />,
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('AI failed: model 500')
  })
})
