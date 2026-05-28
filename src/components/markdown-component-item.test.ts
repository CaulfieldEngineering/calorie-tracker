import { describe, it, expect } from 'vitest'

/**
 * Coverage for the Components-item pattern regex used by
 * MarkdownImpl's <li> renderer (#123).
 *
 * The regex itself lives inline in MarkdownImpl.tsx; this test
 * re-declares the same shape so a future tweak to MarkdownImpl
 * needs a deliberate change here too. The patterns under test are
 * exactly the lines BASE_SYSTEM teaches the AI to emit for
 * multi-component meals — anything beyond that should fall through
 * to the default <li> renderer (the third "DOES NOT match" group).
 */
const COMPONENT_ITEM_RE =
  /^\s*(.+?)\s*(?:\(([^)]+)\))?\s*[—-]\s*(\d+(?:\.\d+)?)\s*kcal\s*[·•]?\s*P(\d+(?:\.\d+)?)\s*C(\d+(?:\.\d+)?)\s*F(\d+(?:\.\d+)?)\s*$/i

describe('Components-item pattern', () => {
  it('matches Joe Burger row from the screenshot', () => {
    const m = 'Burger, bacon, cheese & queso (full dish minus bun) — 1020 kcal · P53 C28 F78'.match(
      COMPONENT_ITEM_RE,
    )
    expect(m).not.toBeNull()
    expect(m![1].trim()).toBe('Burger, bacon, cheese & queso')
    expect(m![2]).toBe('full dish minus bun')
    expect(m![3]).toBe('1020')
    expect(m![4]).toBe('53')
    expect(m![5]).toBe('28')
    expect(m![6]).toBe('78')
  })

  it('matches FlavCity smoothie components', () => {
    expect(
      'FlavCity Chocolate Protein Powder (1 scoop, 35 g) — 130 kcal · P25 C2 F2'.match(
        COMPONENT_ITEM_RE,
      ),
    ).not.toBeNull()
    expect(
      'Silk Coconut Milk (400 ml) — 150 kcal · P2 C14 F9'.match(COMPONENT_ITEM_RE),
    ).not.toBeNull()
  })

  it('matches when portion is omitted', () => {
    const m = 'Plain chicken breast — 165 kcal · P31 C0 F4'.match(COMPONENT_ITEM_RE)
    expect(m).not.toBeNull()
    expect(m![1].trim()).toBe('Plain chicken breast')
    expect(m![2]).toBeUndefined()
  })

  it('accepts hyphen separator as well as em-dash', () => {
    const m = 'Item - 100 kcal · P10 C5 F2'.match(COMPONENT_ITEM_RE)
    expect(m).not.toBeNull()
  })

  it('accepts decimals in macro values', () => {
    const m = 'Almond butter (1 tbsp) — 95.5 kcal · P3.5 C3 F8.5'.match(COMPONENT_ITEM_RE)
    expect(m).not.toBeNull()
    expect(m![3]).toBe('95.5')
  })

  // Things that intentionally fall through to the default <li> renderer.
  it('does NOT match lines without macro tuple', () => {
    expect('Bun removed (subtracted ~150 kcal, ~28g carbs) — deducted from totals'.match(
      COMPONENT_ITEM_RE,
    )).toBeNull()
    expect('Just a comment with no numbers'.match(COMPONENT_ITEM_RE)).toBeNull()
    expect('Half a banana — see notes'.match(COMPONENT_ITEM_RE)).toBeNull()
  })

  it('does NOT match a partial macro tuple', () => {
    expect('Item — 100 kcal · P10'.match(COMPONENT_ITEM_RE)).toBeNull()
    expect('Item — 100 kcal'.match(COMPONENT_ITEM_RE)).toBeNull()
    expect('Item — kcal · P10 C5 F2'.match(COMPONENT_ITEM_RE)).toBeNull()
  })
})
