import { describe, it, expect } from 'vitest'
import { denormalizeEscapes, stripMarkdownMarkers } from './markdown-normalize'

/**
 * Regression coverage for the AI-emitted-literal-escape symptom
 * (devnote #122). The bug the user saw was a Miller's Ale House
 * Description with literal `\n` chars rendering as visible text in
 * the EntryDetailModal instead of triggering newlines + bullet
 * list + bold formatting.
 */
describe('denormalizeEscapes', () => {
  it('passes through plain text untouched', () => {
    expect(denormalizeEscapes('hello world')).toBe('hello world')
  })

  it('converts literal \\n to a newline', () => {
    expect(denormalizeEscapes('a\\nb')).toBe('a\nb')
  })

  it('converts paired literal \\n\\n to two newlines', () => {
    expect(denormalizeEscapes('a\\n\\nb')).toBe('a\n\nb')
  })

  it('converts literal \\r\\n to a single newline', () => {
    expect(denormalizeEscapes('a\\r\\nb')).toBe('a\nb')
  })

  it('converts literal \\t to a tab', () => {
    expect(denormalizeEscapes('a\\tb')).toBe('a\tb')
  })

  it('leaves actual newlines intact', () => {
    expect(denormalizeEscapes('a\nb\n\nc')).toBe('a\nb\n\nc')
  })

  it('translates the real-world Miller\'s Ale House symptom', () => {
    const literal =
      'corn & pico.\\n\\n**Components:**\\n- **Burger** — 1020 kcal\\n- **Bun removed** — deducted'
    const expected =
      'corn & pico.\n\n**Components:**\n- **Burger** — 1020 kcal\n- **Bun removed** — deducted'
    expect(denormalizeEscapes(literal)).toBe(expected)
  })

  it('does NOT touch lone backslashes outside known escape sequences', () => {
    // The helper is conservative — `\\` (literal single backslash) and
    // `\"` are intentionally left alone so legitimate content (path
    // examples, escaped quotes that JSON.parse already handled)
    // survives untouched.
    expect(denormalizeEscapes('foo \\ bar')).toBe('foo \\ bar')
    expect(denormalizeEscapes('quote \\" still here')).toBe('quote \\" still here')
  })

  it('returns empty / non-string input verbatim', () => {
    expect(denormalizeEscapes('')).toBe('')
    // @ts-expect-error — verifying runtime safety on garbage input
    expect(denormalizeEscapes(null)).toBe(null)
  })
})

describe('stripMarkdownMarkers (Suspense fallback for chunk-load failure)', () => {
  it('strips bold ** runs', () => {
    expect(stripMarkdownMarkers('**Components:**')).toBe('Components:')
    expect(stripMarkdownMarkers('a **bold** word')).toBe('a bold word')
  })

  it('strips bold __ runs', () => {
    expect(stripMarkdownMarkers('__strong__ word')).toBe('strong word')
  })

  it('strips emphasis * and _ but leaves apostrophes', () => {
    expect(stripMarkdownMarkers('an *italic* word')).toBe('an italic word')
    expect(stripMarkdownMarkers('an _emphasis_ word')).toBe('an emphasis word')
    // Don't accidentally chew apostrophes that look like _ or * boundaries.
    expect(stripMarkdownMarkers("the user's bacon")).toBe("the user's bacon")
  })

  it('strips strikethrough', () => {
    expect(stripMarkdownMarkers('~~old~~ price')).toBe('old price')
  })

  it('strips inline code', () => {
    expect(stripMarkdownMarkers('the `kcal` field')).toBe('the kcal field')
  })

  it('strips links to label only', () => {
    expect(stripMarkdownMarkers('see [Chick-fil-A](https://example.com) menu'))
      .toBe('see Chick-fil-A menu')
  })

  it('preserves real newlines + bullet markers', () => {
    const input = '**Title**\n\n**Components:**\n- **Burger** — 1020\n- **Bun** — deducted'
    const expected = 'Title\n\nComponents:\n- Burger — 1020\n- Bun — deducted'
    expect(stripMarkdownMarkers(input)).toBe(expected)
  })

  it("strips the user's Miller's Ale House regression input", () => {
    const input =
      "**Miller's Ale House Bacon Cheeseburger Queso Dunk** — ordered without the bun.\n\n**Components:**\n- **Burger** — 1020 kcal · P53 C28 F78"
    const expected =
      "Miller's Ale House Bacon Cheeseburger Queso Dunk — ordered without the bun.\n\nComponents:\n- Burger — 1020 kcal · P53 C28 F78"
    expect(stripMarkdownMarkers(input)).toBe(expected)
  })

  it('handles empty / non-string', () => {
    expect(stripMarkdownMarkers('')).toBe('')
    // @ts-expect-error — verifying runtime safety
    expect(stripMarkdownMarkers(undefined)).toBe(undefined)
  })
})
