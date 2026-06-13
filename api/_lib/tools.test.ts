import { describe, it, expect } from 'vitest'
import { classifyThrown, validateSaveAgainstRecent } from './tools'

/**
 * Coverage for the #88 → #97 save/update guardrail validator.
 *
 * The bugs this prevents:
 *  - #84 / #88: AI bundling prior-turn items into save_food_entries
 *    (over-permissive validator)
 *  - #97: legit conversational updates rejected because the user's
 *    latest message ("look them up", "chocolate covered") has no
 *    token overlap with the EXISTING entry being corrected
 *    (over-strict validator)
 */

type Recent = Array<{ text: string; hasImages: boolean }>

const r = (...texts: string[]): Recent =>
  texts.map((text) => ({ text, hasImages: false }))

describe('validateSaveAgainstRecent — CREATE flow', () => {
  it('accepts a save with title tokens in the latest message', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entry',
      false,
      [{ candidateTitle: 'Chicken Burrito', candidateDesc: '', label: 'Chicken Burrito' }],
      r('I just had a chicken burrito for lunch'),
      3,
    )
    expect(res.ok).toBe(true)
  })

  it('accepts when title appears in user message 2 turns back (window=3)', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entry',
      false,
      [{ candidateTitle: 'Garden Salad', candidateDesc: '', label: 'Garden Salad' }],
      r('actually use 200 cal', 'ok change the calories', 'log my garden salad'),
      3,
    )
    expect(res.ok).toBe(true)
  })

  it('rejects when title not mentioned anywhere in the window', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entry',
      false,
      [{ candidateTitle: 'Yesterday Burrito', candidateDesc: '', label: 'Yesterday Burrito' }],
      r('change the calories', 'fix it'),
      3,
    )
    expect(res.ok).toBe(false)
    expect(res.rejection).toMatch(/REJECTED/)
  })

  it('catch-all phrase on latest message overrides everything', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entries',
      true,
      [
        { candidateTitle: 'A', candidateDesc: '', label: 'A' },
        { candidateTitle: 'B', candidateDesc: '', label: 'B' },
      ],
      r('log all of those'),
      3,
    )
    expect(res.ok).toBe(true)
  })

  it("'look them up' is now a catch-all (#97 widened)", () => {
    const res = validateSaveAgainstRecent(
      'update_food_entry',
      false,
      [{ candidateTitle: 'Tru Fru Strawberries', candidateDesc: '', label: 'Tru Fru Strawberries' }],
      r('look them up', 'are these chocolate-covered tru fru strawberries?'),
      5,
    )
    expect(res.ok).toBe(true)
  })

  it("'go ahead' is a catch-all (#97 widened)", () => {
    const res = validateSaveAgainstRecent(
      'update_food_entry',
      false,
      [{ candidateTitle: 'Whatever', candidateDesc: '', label: 'Whatever' }],
      r('go ahead'),
      5,
    )
    expect(res.ok).toBe(true)
  })

  it('bulk save with 1 unmatched item out of 3 is allowed (tolerance)', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entries',
      true,
      [
        { candidateTitle: 'Chicken Burrito', candidateDesc: '', label: 'Chicken Burrito' },
        { candidateTitle: 'Iced Coffee', candidateDesc: '', label: 'Iced Coffee' },
        { candidateTitle: 'Mystery Item', candidateDesc: '', label: 'Mystery Item' },
      ],
      r('chicken burrito and iced coffee'),
      3,
    )
    expect(res.ok).toBe(true)
  })

  it('bulk save with 2+ unmatched items is rejected (bundling)', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entries',
      true,
      [
        { candidateTitle: 'Chicken Burrito', candidateDesc: '', label: 'Chicken Burrito' },
        { candidateTitle: 'Mystery One', candidateDesc: '', label: 'Mystery One' },
        { candidateTitle: 'Mystery Two', candidateDesc: '', label: 'Mystery Two' },
      ],
      r('chicken burrito'),
      3,
    )
    expect(res.ok).toBe(false)
  })
})

describe('validateSaveAgainstRecent — #130 branded-title regression', () => {
  // The actual production rejections Joe hit on the "Just one fritter"
  // turn. Both should now pass — a single content-token overlap is
  // enough evidence the title isn't bundled in from a prior unrelated
  // conversation.

  it('accepts "Favorite Day Glazed Apple Fritter" when the user said "fritter"', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entry',
      false,
      [{ candidateTitle: 'Favorite Day Glazed Apple Fritter', candidateDesc: '', label: 'Favorite Day Glazed Apple Fritter' }],
      r('Just one fritter', 'Snacks I had.', 'Granola in yogurt as a snack'),
      3,
    )
    expect(res.ok).toBe(true)
  })

  it('accepts "Costco Pot Roast with Mashed Potatoes" when the user said "Costco pot roast and mashed potatoes for dinner"', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entry',
      false,
      [{ candidateTitle: 'Costco Pot Roast with Mashed Potatoes', candidateDesc: '', label: 'Costco Pot Roast with Mashed Potatoes' }],
      r('Costco pot roast and mashed potatoes for dinner'),
      3,
    )
    expect(res.ok).toBe(true)
  })

  it('accepts "Kirkland Signature Organic Whole Milk" when the user said "whole milk"', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entry',
      false,
      [{ candidateTitle: 'Kirkland Signature Organic Whole Milk', candidateDesc: '', label: 'Kirkland Signature Organic Whole Milk' }],
      r('I had whole milk with lunch'),
      3,
    )
    expect(res.ok).toBe(true)
  })

  it('still rejects "Kirkland Grass-Fed Beef Stick" against "Just one fritter" (no overlap)', () => {
    // The bundling protection is preserved: titles with ZERO content-
    // token overlap with the recent window still reject. This is the
    // actual prior-turn bundling signature.
    const res = validateSaveAgainstRecent(
      'save_food_entry',
      false,
      [{ candidateTitle: 'Kirkland Grass-Fed Beef Stick', candidateDesc: '', label: 'Kirkland Grass-Fed Beef Stick' }],
      r('Just one fritter'),
      3,
    )
    expect(res.ok).toBe(false)
    expect(res.rejection).toMatch(/REJECTED/)
  })

  it('still rejects a bulk call where 2+ items have zero overlap', () => {
    // Joe's actual turn produced this shape — the fritter would now
    // pass on its own but the beef stick is still a no-overlap, and
    // with 2 of 2 failing (only fritter passes) the bulk rule still
    // catches genuine bundling.
    const res = validateSaveAgainstRecent(
      'save_food_entries',
      true,
      [
        { candidateTitle: 'Kirkland Grass-Fed Beef Stick', candidateDesc: '', label: 'Kirkland Grass-Fed Beef Stick' },
        { candidateTitle: 'Random Mystery Wrap', candidateDesc: '', label: 'Random Mystery Wrap' },
      ],
      r('Just one fritter'),
      3,
    )
    expect(res.ok).toBe(false)
  })

  it('description-only fallback still uses the 50% ratio (title empty path)', () => {
    // When the AI omits a title, fall back to ≥50% on description.
    // Single matching token is not enough on this path (we're being
    // strict because the description is freeform commentary, not the
    // food identity).
    const res = validateSaveAgainstRecent(
      'save_food_entry',
      false,
      [{ candidateTitle: '', candidateDesc: 'a leftover slice from yesterday', label: 'slice' }],
      r('slice'),
      3,
    )
    // 1 hit / 4 description tokens (after stopword filter) = 25% < 50%
    expect(res.ok).toBe(false)
  })
})

describe('validateSaveAgainstRecent — UPDATE flow', () => {
  it('accepts an update when the existing-row title overlaps with a message a few turns back', () => {
    // Simulates the Tru Fru scenario: user logged "Tru Fru Strawberries"
    // 4 turns ago, then said "chocolate covered. look them up" — the AI
    // wants to update_food_entry on the existing row.
    const recent: Recent = [
      { text: 'Chocolate covered. Look them up', hasImages: false },
      { text: 'no, the ones in dark chocolate', hasImages: false },
      { text: 'sec let me find them', hasImages: false },
      { text: 'log my tru fru strawberries', hasImages: false },
    ]
    const res = validateSaveAgainstRecent(
      'update_food_entry',
      false,
      [
        {
          // existing-row title — what executeTool fetches before validation
          candidateTitle: 'Tru Fru Strawberries',
          candidateDesc: 'Frozen strawberries',
          label: 'Tru Fru Strawberries',
        },
      ],
      recent,
      5,
    )
    // Even WITHOUT the "look them up" catch-all this would pass (turn 4
    // has the tokens). With the catch-all it passes earlier — either
    // way the result is allow.
    expect(res.ok).toBe(true)
  })

  it('rejects an update when the existing-row title appears nowhere in the window', () => {
    const res = validateSaveAgainstRecent(
      'update_food_entry',
      false,
      [{ candidateTitle: 'Yesterday Sandwich', candidateDesc: '', label: 'Yesterday Sandwich' }],
      r('what was my breakfast', 'show me today', 'thanks'),
      5,
    )
    expect(res.ok).toBe(false)
  })

  it('image-only short message caps at 2 entries', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entries',
      true,
      [
        { candidateTitle: 'A', candidateDesc: '', label: 'A' },
        { candidateTitle: 'B', candidateDesc: '', label: 'B' },
        { candidateTitle: 'C', candidateDesc: '', label: 'C' },
      ],
      [{ text: 'lunch', hasImages: true }],
      3,
    )
    expect(res.ok).toBe(false)
    expect(res.rejection).toMatch(/at most 2 items/)
  })

  it('image-only short message under the cap is allowed', () => {
    const res = validateSaveAgainstRecent(
      'save_food_entries',
      true,
      [
        { candidateTitle: 'A', candidateDesc: '', label: 'A' },
        { candidateTitle: 'B', candidateDesc: '', label: 'B' },
      ],
      [{ text: 'lunch', hasImages: true }],
      3,
    )
    expect(res.ok).toBe(true)
  })
})

describe('classifyThrown — #102 structured error contract', () => {
  it('NocoDB 429 message maps to throttled', () => {
    const r = classifyThrown(new Error('NocoDB list 429: "ThrottlerException: Too Many Requests"'))
    expect(r.ok).toBe(false)
    expect(r.error_type).toBe('throttled')
    expect(r.user_facing_hint).toMatch(/rate limit/i)
  })

  it('NocoCircuitOpenError-shaped message maps to circuit_open', () => {
    const r = classifyThrown(new Error('NocoDB circuit open until 2026-05-21T03:00:00Z'))
    expect(r.error_type).toBe('circuit_open')
    expect(r.user_facing_hint).toMatch(/retry|cooldown/i)
  })

  it('404 message maps to not_found', () => {
    const r = classifyThrown(new Error('NocoDB list 404: row not found'))
    expect(r.error_type).toBe('not_found')
  })

  it('400 message maps to invalid_args', () => {
    const r = classifyThrown(new Error('NocoDB update 400: invalid column'))
    expect(r.error_type).toBe('invalid_args')
  })

  it('timeout maps to network', () => {
    const r = classifyThrown(new Error('listEntries: timed out after 20s'))
    expect(r.error_type).toBe('network')
  })

  it('unknown errors fall through to unknown', () => {
    const r = classifyThrown(new Error('something weird happened'))
    expect(r.error_type).toBe('unknown')
  })

  it('non-Error thrown values still get classified', () => {
    const r = classifyThrown('429: too many')
    expect(r.error_type).toBe('throttled')
  })
})
