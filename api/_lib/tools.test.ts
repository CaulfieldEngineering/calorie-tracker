import { describe, it, expect } from 'vitest'
import {
  classifyThrown,
  formatEntryLine,
  normalizeDateTime,
  repairSwallowedEntryArgs,
  saveEntryFieldErrors,
  validateSaveAgainstRecent,
} from './tools'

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

describe('normalizeDateTime (#131 audit)', () => {
  // The whole point of normalizeDateTime is to take whatever the AI
  // proposes + the client's local clock and produce a real UTC
  // instant. Coverage that locks in the no-TZ-marker path so a future
  // refactor doesn't accidentally re-stamp naive timestamps as UTC.

  it('naive timestamp + EDT clientNow → UTC instant 4 hours later', () => {
    // Joe in EDT (UTC-04:00). AI proposes "2026-06-12 20:57:00" as
    // the wall-clock time when the user said "I had dinner at 9".
    // Expected: stored as 2026-06-13 00:57:00 UTC.
    const out = normalizeDateTime('2026-06-12 20:57:00', '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-13 00:57:00')
  })

  it('naive timestamp + UTC clientNow → unchanged (no shift)', () => {
    const out = normalizeDateTime('2026-06-12 14:30:00', '2026-06-12T14:30:00Z')
    expect(out).toBe('2026-06-12 14:30:00')
  })

  it('explicit Z suffix is respected verbatim (no double-shift)', () => {
    const out = normalizeDateTime('2026-06-13T00:57:00Z', '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-13 00:57:00')
  })

  it('explicit ±HH:MM offset is respected verbatim', () => {
    // 2026-06-12T20:57-04:00 = 2026-06-13T00:57Z
    const out = normalizeDateTime('2026-06-12T20:57:00-04:00', '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-13 00:57:00')
  })

  it('date-only input pads to midnight local then converts to UTC', () => {
    // EDT midnight = UTC 04:00 the same calendar day.
    const out = normalizeDateTime('2026-06-12', '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-12 04:00:00')
  })

  it('falls back to clientNow when no datetime supplied', () => {
    // clientNow is local-with-offset; the function should parse it
    // as an instant and emit UTC. 2026-06-12T20:58-04:00 = 00:58Z
    const out = normalizeDateTime(undefined, '2026-06-12T20:58:00-04:00')
    expect(out).toBe('2026-06-13 00:58:00')
  })

  it('handles westward-most case (PST, UTC-08:00)', () => {
    // Naive "2026-06-12 23:30:00" PST → 2026-06-13 07:30 UTC
    const out = normalizeDateTime('2026-06-12 23:30:00', '2026-06-12T23:30:00-08:00')
    expect(out).toBe('2026-06-13 07:30:00')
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

/**
 * Meal-JSON regression (2026-07-17): the model emits the description's
 * closing quote as an escaped `\"`, swallowing meal/calories/macros/citations
 * into the description string. The arguments JSON.parse cleanly to just
 * { title, description }, so a null-macro row was silently written.
 *
 * These fixtures are the EXACT shape of the parsed (post-JSON.parse) objects
 * seen in prod ChatHistory #1231 (Publix) and #1235 (Tattooed Chef): a title,
 * plus a description whose tail is the un-escaped, swallowed field set.
 */
describe('repairSwallowedEntryArgs — meal-JSON escaped-quote salvage', () => {
  it('salvages the Publix case: description tail → real fields', () => {
    const parsed = {
      title: 'Publix Meal for One Beefsteak Burger',
      description:
        '**Publix Meal for One beefsteak burger** — complete meal with burger, sides, and toppings.", ' +
        '"meal": "Lunch", "calories": 660, "protein_g": 30, "carbs_g": 24, "fat_g": 49, ' +
        '"ai_confidence": "high", "datetime": "2026-07-17 12:30:00", ' +
        '"citations": [{"tier": 3, "title": "Publix Delivery"}]',
    }
    const r = repairSwallowedEntryArgs(parsed)
    expect(r.meal).toBe('Lunch')
    expect(r.calories).toBe(660)
    expect(r.protein_g).toBe(30)
    expect(r.carbs_g).toBe(24)
    expect(r.fat_g).toBe(49)
    expect(r.ai_confidence).toBe('high')
    // The real description is recovered without the swallowed JSON tail.
    expect(r.description).toBe(
      '**Publix Meal for One beefsteak burger** — complete meal with burger, sides, and toppings.',
    )
    expect(Array.isArray(r.citations)).toBe(true)
    expect(saveEntryFieldErrors(r)).toEqual([])
  })

  it('salvages when calories is the first swallowed field (field reorder)', () => {
    const parsed = {
      title: 'Snack',
      description: 'A handful of almonds.", "calories": 170, "meal": "Snack", "protein_g": 6, "carbs_g": 6, "fat_g": 15',
    }
    const r = repairSwallowedEntryArgs(parsed)
    expect(r.calories).toBe(170)
    expect(r.meal).toBe('Snack')
    expect(saveEntryFieldErrors(r)).toEqual([])
  })

  it('is a no-op on a well-formed entry (fields already present)', () => {
    const parsed = {
      title: 'Banana',
      description: 'One medium banana.',
      meal: 'Snack',
      calories: 105,
      protein_g: 1,
      carbs_g: 27,
      fat_g: 0,
    }
    expect(repairSwallowedEntryArgs(parsed)).toBe(parsed) // same reference, untouched
  })

  it('does not touch a normal description with no swallowed-field signature', () => {
    const parsed = { title: 'Water', description: 'A glass of water, no calories.' }
    const r = repairSwallowedEntryArgs(parsed)
    expect(r).toBe(parsed)
    // still invalid — validator will reject (correct: this is genuinely
    // missing macros, not a salvageable corruption).
    expect(saveEntryFieldErrors(r).length).toBeGreaterThan(0)
  })

  it('leaves the entry unchanged when the tail cannot be reparsed (truncated mid-string)', () => {
    const parsed = {
      title: 'Cut Off',
      description: 'Something.", "meal": "Lun', // tail is an unterminated string
    }
    const r = repairSwallowedEntryArgs(parsed)
    // `{"meal": "Lun}` → JSON.parse throws → returns input untouched.
    expect(r).toBe(parsed)
    expect(saveEntryFieldErrors(r).length).toBeGreaterThan(0)
  })

  it('partially salvages then still rejects when only some fields survive', () => {
    // A tail with meal+calories but missing the macros is valid JSON, so it
    // salvages what it can — and the validator still rejects it (no silent
    // half-written row). This is the correct belt-and-suspenders behavior.
    const parsed = {
      title: 'Half',
      description: 'Half meal.", "meal": "Lunch", "calories": 400',
    }
    const r = repairSwallowedEntryArgs(parsed)
    expect(r.meal).toBe('Lunch')
    expect(r.calories).toBe(400)
    expect(saveEntryFieldErrors(r).sort()).toEqual(['carbs_g', 'fat_g', 'protein_g'].sort())
  })
})

describe('saveEntryFieldErrors — required-field validation', () => {
  const good = { meal: 'Lunch', calories: 500, protein_g: 20, carbs_g: 40, fat_g: 15 }

  it('accepts a complete entry', () => {
    expect(saveEntryFieldErrors(good)).toEqual([])
  })

  it('accepts a skipped-meal entry (all-zero macros are valid)', () => {
    expect(
      saveEntryFieldErrors({ meal: 'Breakfast', calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }),
    ).toEqual([])
  })

  it('flags the null-macro corruption (only title/description survived)', () => {
    expect(saveEntryFieldErrors({ title: 'X', description: 'Y' }).sort()).toEqual(
      ['calories', 'carbs_g', 'fat_g', 'meal', 'protein_g'].sort(),
    )
  })

  it('rejects an invalid meal enum', () => {
    expect(saveEntryFieldErrors({ ...good, meal: 'Brunch' })).toContain('meal')
  })

  it('rejects non-numeric / NaN macros', () => {
    expect(saveEntryFieldErrors({ ...good, calories: '660' })).toContain('calories')
    expect(saveEntryFieldErrors({ ...good, fat_g: NaN })).toContain('fat_g')
  })
})

/**
 * FoodEntries.DateTime is real UTC, so rendering it with toISOString() printed
 * the UTC wall clock into a block captioned "Today's entries": Joe's 08:00 EDT
 * breakfast showed as 12:00 and his 20:00 dinner as 00:00 — the NEXT day's
 * clock. Meal-of-day reasoning, duplicate detection, and the CLEANUP rule
 * (which flags entries stamped after the current local time as AI-invented)
 * all ran on those wrong numbers.
 */
describe('formatEntryLine', () => {
  const EDT = -240 // UTC-4

  const entry = (dateTime: string) => ({
    Id: 7,
    DateTime: dateTime,
    Meal: 'Breakfast',
    Title: 'Huel',
    Calories: 330,
  })

  it('renders the USER-LOCAL clock, not UTC', () => {
    expect(formatEntryLine(entry('2026-07-24 12:00:00+00:00'), EDT)).toBe(
      'entry_id=7 | 08:00 Breakfast | Huel | 330 kcal',
    )
  })

  it('keeps a late-evening entry on the same local clock day', () => {
    // 2026-07-25T00:30Z is 20:30 EDT on Jul 24 — it must not read as 00:30.
    expect(formatEntryLine(entry('2026-07-25 00:30:00+00:00'), EDT)).toContain('| 20:30 ')
  })

  it('degrades to --:-- for a missing or unparseable DateTime', () => {
    expect(formatEntryLine(entry(''), EDT)).toContain('| --:-- ')
    expect(formatEntryLine(entry('not-a-date'), EDT)).toContain('| --:-- ')
  })
})
