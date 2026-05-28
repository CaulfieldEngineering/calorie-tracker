import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

/**
 * Actual markdown renderer (devnote #83 batch 1). Split out from
 * Markdown.tsx so React.lazy can dynamic-import this module,
 * keeping react-markdown + remark-gfm (~100 KB combined gzipped)
 * out of the initial JS bundle. The lazy wrapper in Markdown.tsx
 * is what the rest of the app imports.
 *
 * Default export is required for React.lazy's contract.
 */
export default function MarkdownImpl({ text }: { text: string }) {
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
            // break-all so a 200-char auto-bug-reported URL wraps inside
            // the bubble instead of pushing the bubble (and the whole
            // chat scroll container) horizontally (#121).
            <a href={href} target="_blank" rel="noreferrer" className="break-all text-sky-400 underline">
              {children}
            </a>
          ),
          code: ({ children }) => (
            // break-words for inline code so a long identifier or path
            // doesn't push the bubble width (#121).
            <code className="break-words rounded bg-slate-700 px-1 py-0.5 text-[0.85em]">{children}</code>
          ),
          pre: ({ children }) => (
            // max-w-full keeps a wide code block contained to the
            // bubble; the existing overflow-x-auto then scrolls inside
            // the pre rather than letting it push the parent (#121).
            <pre className="my-1 max-w-full overflow-x-auto rounded-lg bg-slate-950 p-2 text-xs">{children}</pre>
          ),
          hr: () => <hr className="my-2 border-slate-700" />,
          blockquote: ({ children }) => (
            <blockquote className="my-1 border-l-2 border-slate-600 pl-2 text-slate-300">
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            // Wrap the table in an overflow-x-auto + max-w-full container
            // so a wide markdown table scrolls internally instead of
            // pushing the bubble's width (#121).
            <div className="my-1 max-w-full overflow-x-auto">
              <table className="border-collapse text-xs">{children}</table>
            </div>
          ),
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
