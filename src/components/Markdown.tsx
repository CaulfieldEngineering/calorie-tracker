import { lazy, Suspense, useMemo } from 'react'
import { denormalizeEscapes, stripMarkdownMarkers } from '../lib/markdown-normalize'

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
 *
 * #122: run text through denormalizeEscapes before rendering so legacy
 * rows that were persisted with literal `\n` characters (the AI tool
 * call double-escape symptom) render with the intended newlines.
 * Live AI-generated streaming text contains real newlines and is
 * unaffected — the helper only rewrites the literal escape sequences.
 */
const MarkdownImpl = lazy(() => import('./MarkdownImpl'))

export function Markdown({ text }: { text: string }) {
  const normalized = useMemo(() => denormalizeEscapes(text), [text])
  // Fallback (#122) — strip markdown markers so the user sees clean
  // text while the lazy chunk loads and, more importantly, when it
  // FAILS to load (auto-bug "Failed to fetch dynamically imported
  // module" — common right after deploys when the cached index.js
  // references a chunk hash that no longer exists). whitespace-pre-wrap
  // preserves real newlines so paragraph structure stays intact.
  const stripped = useMemo(() => stripMarkdownMarkers(normalized), [normalized])
  return (
    <Suspense fallback={<span className="whitespace-pre-wrap">{stripped}</span>}>
      <MarkdownImpl text={normalized} />
    </Suspense>
  )
}
