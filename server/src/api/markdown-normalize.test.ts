import { describe, it, expect } from 'vitest'
import { denormalizeEscapes } from './markdown-normalize'

/**
 * Server-side mirror of src/lib/markdown-normalize.test.ts.
 * The helper is duplicated across api/ and src/ (no cross-package
 * imports), so the regression suite is too.
 */
describe('denormalizeEscapes (server)', () => {
  it('passes through plain text untouched', () => {
    expect(denormalizeEscapes('hello world')).toBe('hello world')
  })

  it('converts literal \\n / \\n\\n / \\r\\n / \\t', () => {
    expect(denormalizeEscapes('a\\nb')).toBe('a\nb')
    expect(denormalizeEscapes('a\\n\\nb')).toBe('a\n\nb')
    expect(denormalizeEscapes('a\\r\\nb')).toBe('a\nb')
    expect(denormalizeEscapes('a\\tb')).toBe('a\tb')
  })

  it('translates the Miller\'s Ale House regression input verbatim', () => {
    const literal =
      'corn & pico.\\n\\n**Components:**\\n- **Burger** — 1020\\n- **Bun removed** — deducted'
    const expected =
      'corn & pico.\n\n**Components:**\n- **Burger** — 1020\n- **Bun removed** — deducted'
    expect(denormalizeEscapes(literal)).toBe(expected)
  })

  it('leaves actual newlines and unrecognised backslashes alone', () => {
    expect(denormalizeEscapes('a\nb\n\nc')).toBe('a\nb\n\nc')
    expect(denormalizeEscapes('foo \\ bar')).toBe('foo \\ bar')
  })

  it('handles empty / non-string', () => {
    expect(denormalizeEscapes('')).toBe('')
    // @ts-expect-error — verifying runtime safety
    expect(denormalizeEscapes(undefined)).toBe(undefined)
  })
})
