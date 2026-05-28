import React from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

/**
 * Actual markdown renderer (devnote #83 batch 1; polish pass #123).
 * Split out from Markdown.tsx so React.lazy can dynamic-import this
 * module, keeping react-markdown + remark-gfm (~100 KB combined
 * gzipped) out of the initial JS bundle. The lazy wrapper in
 * Markdown.tsx is what the rest of the app imports.
 *
 * Default export is required for React.lazy's contract.
 */

/**
 * Component-item pattern from BASE_SYSTEM's COMPONENT ITEMIZATION
 * rule (#114). The AI emits multi-component meals as a bulleted
 * list where each line is:
 *
 *     **<Component name>** (<portion>) — <kcal> kcal · P<#> C<#> F<#>
 *
 * When an <li>'s flattened text content matches this shape we render
 * a two-line layout with colored macro pills (#123) instead of the
 * default bullet — the macro numbers are the actual information,
 * and stacking them on their own line makes a multi-component meal
 * scannable at a glance.
 *
 *   1. Name + optional portion  (top line, semibold)
 *   2. kcal · P# · C# · F#       (bottom line, small + colored)
 *
 * Conservative — only triggers when both the name AND the full macro
 * tuple are present. Items without macros (e.g. "Bun removed —
 * deducted from totals") fall through to the standard <li>.
 *
 * Macros: kcal stays slate-100 (most important), P=emerald, C=amber,
 * F=sky. Matches the color hints elsewhere in the app where macros
 * appear inline.
 */
const COMPONENT_ITEM_RE =
  /^\s*(.+?)\s*(?:\(([^)]+)\))?\s*[—-]\s*(\d+(?:\.\d+)?)\s*kcal\s*[·•]?\s*P(\d+(?:\.\d+)?)\s*C(\d+(?:\.\d+)?)\s*F(\d+(?:\.\d+)?)\s*$/i

function flattenText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join('')
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode }
    return flattenText(props.children)
  }
  return ''
}

interface ComponentItem {
  name: string
  portion?: string
  kcal: string
  p: string
  c: string
  f: string
}

function detectComponentItem(children: React.ReactNode): ComponentItem | null {
  const flat = flattenText(children).replace(/\s+/g, ' ').trim()
  if (!flat) return null
  const m = flat.match(COMPONENT_ITEM_RE)
  if (!m) return null
  const [, rawName, portion, kcal, p, c, f] = m
  const name = rawName.replace(/\s+\($/, '').trim()
  if (!name) return null
  return { name, portion: portion?.trim(), kcal, p, c, f }
}

function ComponentListItem({ item }: { item: ComponentItem }) {
  return (
    <li className="my-1 list-none pl-0 marker:hidden">
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="font-semibold text-slate-100">{item.name}</span>
          {item.portion && (
            <span className="text-[0.85em] text-slate-500">({item.portion})</span>
          )}
        </div>
        <div className="text-[0.85em] tabular-nums text-slate-400">
          <span className="font-semibold text-slate-200">{item.kcal} kcal</span>
          <span className="mx-1.5 text-slate-600">·</span>
          <span className="text-emerald-400">P{item.p}</span>
          <span className="mx-1 text-slate-600">·</span>
          <span className="text-amber-400">C{item.c}</span>
          <span className="mx-1 text-slate-600">·</span>
          <span className="text-sky-400">F{item.f}</span>
        </div>
      </div>
    </li>
  )
}

/**
 * The "Components:" header itself (`**Components:**` on its own line)
 * gets a small-caps treatment so it reads as a section label rather
 * than a generic bold span. Triggered only when the strong content is
 * EXACTLY "Components:" or "Components" (case-insensitive) — every
 * other bold span renders as plain semibold.
 */
function StrongOrSectionHeader({ children }: { children: React.ReactNode }) {
  const flat = flattenText(children).trim()
  if (/^components:?$/i.test(flat)) {
    return (
      <span className="text-[0.75em] font-semibold uppercase tracking-wider text-slate-400">
        {children}
      </span>
    )
  }
  return <strong className="font-bold text-slate-100">{children}</strong>
}

export default function MarkdownImpl({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // Paragraphs — slightly more breathing room than the prior
          // `my-1` so multi-paragraph descriptions read cleanly.
          p: ({ children }) => (
            <p className="my-1.5 leading-relaxed first:mt-0 last:mb-0">{children}</p>
          ),
          // Lists — a bit more left padding for the marker, generous
          // gap between items, dimmed marker so the text is what your
          // eye lands on.
          ul: ({ children }) => (
            <ul className="my-1.5 ml-5 list-disc space-y-1 marker:text-slate-500">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="my-1.5 ml-5 list-decimal space-y-1 marker:text-slate-500">{children}</ol>
          ),
          li: ({ children }) => {
            const item = detectComponentItem(children)
            if (item) return <ComponentListItem item={item} />
            return <li className="pl-1 leading-relaxed">{children}</li>
          },
          strong: ({ children }) => <StrongOrSectionHeader>{children}</StrongOrSectionHeader>,
          em: ({ children }) => <em className="italic">{children}</em>,
          // Headings — a clear three-tier hierarchy. AI rarely emits
          // these but when it does we want them to read as headings,
          // not just slightly-bolder paragraphs.
          h1: ({ children }) => (
            <h3 className="mb-1 mt-3 text-base font-bold text-slate-100 first:mt-0">{children}</h3>
          ),
          h2: ({ children }) => (
            <h3 className="mb-1 mt-3 text-base font-semibold text-slate-100 first:mt-0">{children}</h3>
          ),
          h3: ({ children }) => (
            <h3 className="mb-1 mt-2 text-sm font-semibold text-slate-100 first:mt-0">{children}</h3>
          ),
          a: ({ href, children }) => (
            // break-all so a 200-char auto-bug-reported URL wraps inside
            // the bubble instead of pushing the bubble (and the whole
            // chat scroll container) horizontally (#121).
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="break-all text-sky-400 underline decoration-sky-400/40 underline-offset-2 hover:decoration-sky-400"
            >
              {children}
            </a>
          ),
          code: ({ children }) => (
            // Inline code — small mono pill on a subtle background.
            // break-words so a long identifier or path doesn't push the
            // bubble width (#121).
            <code className="break-words rounded bg-slate-800 px-1 py-0.5 font-mono text-[0.85em] text-slate-200 ring-1 ring-slate-700">
              {children}
            </code>
          ),
          pre: ({ children }) => (
            // max-w-full keeps a wide code block contained to the
            // bubble; the existing overflow-x-auto then scrolls inside
            // the pre rather than letting it push the parent (#121).
            <pre className="my-1.5 max-w-full overflow-x-auto rounded-lg bg-slate-950 p-2 text-xs ring-1 ring-slate-800">
              {children}
            </pre>
          ),
          hr: () => <hr className="my-3 border-slate-700/60" />,
          blockquote: ({ children }) => (
            <blockquote className="my-1.5 border-l-2 border-slate-600 pl-3 italic text-slate-300">
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            // Wrap the table in an overflow-x-auto + max-w-full container
            // so a wide markdown table scrolls internally instead of
            // pushing the bubble's width (#121).
            <div className="my-1.5 max-w-full overflow-x-auto">
              <table className="border-collapse text-xs">{children}</table>
            </div>
          ),
          th: ({ children }) => (
            <th className="border border-slate-700 px-2 py-1 text-left font-semibold text-slate-200">{children}</th>
          ),
          td: ({ children }) => <td className="border border-slate-700 px-2 py-1">{children}</td>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}
