import { lazy, Suspense } from 'react'

/**
 * Lazy wrapper around the actual markdown renderer (devnote #83 batch 1).
 *
 * react-markdown + remark-gfm together are ~100 KB gzipped — significant
 * weight for a feature that doesn't render until the first assistant
 * message hits the screen. Splitting them into a dynamic-import chunk
 * keeps the initial bundle lean and the Chat shell paints sooner.
 *
 * Suspense fallback is plain pre-wrap text so a message bubble briefly
 * shows raw markdown before the renderer upgrades it. After first use
 * the chunk is cached for the rest of the session.
 *
 * Public API (`<Markdown text=… />`) is unchanged so every caller
 * continues to import { Markdown } from this module.
 */
const MarkdownImpl = lazy(() => import('./MarkdownImpl'))

export function Markdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<span className="whitespace-pre-wrap">{text}</span>}>
      <MarkdownImpl text={text} />
    </Suspense>
  )
}
