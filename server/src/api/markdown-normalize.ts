/**
 * Server-side mirror of src/lib/markdown-normalize.ts (devnote #122).
 *
 * Convert AI-emitted literal escape sequences to their actual chars
 * BEFORE persisting to the database. Pairs with the same helper on
 * the client so even legacy rows render correctly without a strict
 * dependence on the backfill.
 *
 * See src/lib/markdown-normalize.ts for the full root-cause writeup
 * and rationale on which escapes we translate.
 */
export function denormalizeEscapes(s: string): string {
  if (typeof s !== 'string' || s.length === 0) return s
  return s
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\\t/g, '\t')
}
