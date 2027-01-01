/**
 * Convert AI-emitted literal escape sequences to their actual chars
 * (devnote #122).
 *
 * Symptom: FoodEntry.Description (and similar AI-authored markdown
 * fields) sometimes stored literal `\n` characters (backslash + n,
 * two bytes) instead of actual newlines. Markdown then renders the
 * `\n` as literal text and the surrounding `**bold**` runs collapse
 * into adjacent bold spans that look like `****`. the user screenshotted
 * the visible mess on a Miller's Ale House entry.
 *
 * Root cause: the tool-schema example in api/_lib/tools.ts used
 * `\\n\\n` to express a JSON-encoded newline. When that schema
 * string was passed to the model, the model saw the literal text
 * `\n\n` (two chars) and faithfully copied it into its tool-call
 * args. JSON.parse then yielded a string containing `\n` literal
 * (two chars: backslash + n) instead of an actual newline.
 *
 * Fix is two-layered:
 *  - Server-side: tool executors call denormalizeEscapes on incoming
 *    description / title / modifier strings before persisting. Tool
 *    schema example also rewritten to use real newlines so the model
 *    sees the right pattern.
 *  - Client-side: the Markdown component calls this on the way in
 *    so legacy rows (already persisted with literal escapes) render
 *    correctly without a backfill being strictly required for the
 *    visible fix.
 *
 * Conservative rule: only translate sequences the AI typically
 * over-escapes (`\n`, `\r\n`, `\r`, `\t`). Avoid `\\` → `\` because
 * that would corrupt legitimate path examples in markdown content.
 * Avoid `\"` → `"` because JSON.parse already handled real escapes;
 * a literal `\"` here means the AI doubled-escaped that too and
 * un-escaping changes meaning more aggressively than we want.
 */
export function denormalizeEscapes(s: string): string {
  if (typeof s !== 'string' || s.length === 0) return s
  return s
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, '\t')
}

/**
 * Strip markdown formatting markers for a read-only fallback view
 * (devnote #122 — Markdown chunk-load fallback).
 *
 * react-markdown is dynamic-imported. On a stale service-worker cache
 * (typical right after a deploy: index.js references a chunk hash
 * that doesn't exist anymore at the old URL), the lazy import fails
 * with "Failed to fetch dynamically imported module" — auto-reported
 * dozens of times in the user's devnote history. While the import is
 * pending OR after it fails, the Suspense fallback renders raw
 * markdown with visible `**` markers, bullet `-`, etc. the user sees a
 * description like `**Components:**\n- **Burger**` as the literal
 * characters and thinks rendering is broken.
 *
 * This stripper removes the most common syntax noise so the fallback
 * looks like clean text:
 *  - `**bold**`, `__bold__` → text
 *  - `*italic*`, `_italic_` → text
 *  - `~~strike~~`           → text
 *  - inline `` `code` ``     → text
 *  - leading `- `, `* `, `1. ` on a line preserved as bullet
 *  - link `[label](url)` → `label`
 *
 * Intentionally minimal — we don't try to reproduce remark-gfm.
 * The lazy chunk eventually upgrades the rendering once it loads,
 * so any rough edges here are transient.
 */
export function stripMarkdownMarkers(s: string): string {
  if (typeof s !== 'string' || s.length === 0) return s
  return s
    // Links: [label](url) → label.
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Strong / bold via ** or __ (paired). Greedy-but-bounded so we
    // don't eat across paragraph boundaries.
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    // Emphasis via * or _.
    .replace(/(^|[^*])\*(?!\*)([^*\n]+?)\*(?!\*)/g, '$1$2')
    .replace(/(^|[^_])_(?!_)([^_\n]+?)_(?!_)/g, '$1$2')
    // Strikethrough.
    .replace(/~~([^~\n]+?)~~/g, '$1')
    // Inline code.
    .replace(/`([^`\n]+)`/g, '$1')
}
