import { describe, it, expect } from 'vitest'
import {
  annotateNewDayMarkers,
  boundOlderForSummary,
  dayMarkerText,
  describeModelFailure,
  friendlyifyModelError,
  isCasualUserMessage,
  markCurrentTurn,
  staleHistorySplit,
  stripDayMarkers,
  summarizeCompletedWork,
  toolCategoryForRejectionCap,
  UNEXPECTED_RESPONSE_MESSAGE,
  weekdayName,
  withTailCacheMarker,
} from './chat'
import type { MessageDayMeta } from './chat'
import type { ORMessage } from './_lib/openrouter.js'

/**
 * Regression coverage for the #105 casual-message detector.
 *
 * The bugs this prevents:
 *  - false positives (stripping context from a real action message
 *    so the AI loses information it needs)
 *  - false negatives are tolerable but tested for the common
 *    casual phrasings that prompted #105 in the first place
 */

const casual = (text: string) =>
  isCasualUserMessage({ text, hasImages: false })

describe('isCasualUserMessage', () => {
  it('greetings are casual', () => {
    expect(casual('Hello')).toBe(true)
    expect(casual('Hi')).toBe(true)
    expect(casual('Hey')).toBe(true)
    expect(casual('Good morning')).toBe(true)
  })

  it('acknowledgments are casual', () => {
    expect(casual('Thanks')).toBe(true)
    expect(casual('ok')).toBe(true)
    expect(casual('Got it')).toBe(true)
    expect(casual('yes')).toBe(true)
    expect(casual('sure')).toBe(true)
    expect(casual('ok got it')).toBe(true)
  })

  it('capability / small-talk questions are casual', () => {
    expect(casual('What can you do?')).toBe(true)
    expect(casual('How are you?')).toBe(true)
    expect(casual("What's up?")).toBe(true)
  })

  it('log requests are NOT casual', () => {
    expect(casual('I had pizza')).toBe(false)
    expect(casual('log my breakfast')).toBe(false)
    expect(casual('save this as a meal')).toBe(false)
    expect(casual('add chicken burrito')).toBe(false)
  })

  it('diary lookups are NOT casual', () => {
    expect(casual('how am I doing today?')).toBe(false)
    expect(casual('what did I eat')).toBe(false)
    expect(casual('show my diary')).toBe(false)
    expect(casual('how many calories left?')).toBe(false)
  })

  it('delete / edit requests are NOT casual', () => {
    expect(casual('delete the coffee')).toBe(false)
    expect(casual('remove that')).toBe(false)
    expect(casual('change the calories')).toBe(false)
  })

  it('messages with images are NEVER casual', () => {
    expect(isCasualUserMessage({ text: 'ok', hasImages: true })).toBe(false)
    expect(isCasualUserMessage({ text: '', hasImages: true })).toBe(false)
  })

  it('empty text is not casual (no context to strip anyway)', () => {
    expect(casual('')).toBe(false)
  })

  it('long messages without keywords stay casual up to 120 chars', () => {
    expect(casual('Hey, just popped in to say hi. Hope all is well.')).toBe(true)
  })

  it('long narrative log entries are NOT casual', () => {
    // 120+ chars OR contains action keyword
    expect(
      casual(
        'I had a burger and fries for lunch at the diner downtown plus a Diet Coke and a small side salad with ranch',
      ),
    ).toBe(false)
  })
})

describe('friendlyifyModelError (#116)', () => {
  it('sanitises ReferenceError-shaped messages', () => {
    expect(friendlyifyModelError('choice is not defined')).toBe(
      'the AI service returned an unexpected response.',
    )
    expect(friendlyifyModelError('x is not defined')).toBe(
      'the AI service returned an unexpected response.',
    )
  })

  it('sanitises TypeError-shaped messages', () => {
    expect(
      friendlyifyModelError("Cannot read properties of undefined (reading 'foo')"),
    ).toBe('the AI service returned an unexpected response.')
    expect(friendlyifyModelError('foo is not a function')).toBe(
      'the AI service returned an unexpected response.',
    )
  })

  it('sanitises SyntaxError-shaped messages', () => {
    expect(friendlyifyModelError('Unexpected token < in JSON at position 0')).toBe(
      'the AI service returned an unexpected response.',
    )
  })

  it('passes legitimate AI errors through (with trailing period)', () => {
    expect(friendlyifyModelError('OpenRouter 503 — model unavailable')).toBe(
      'OpenRouter 503 — model unavailable.',
    )
    expect(friendlyifyModelError('Bedrock prefill 400 error.')).toBe(
      'Bedrock prefill 400 error.',
    )
  })
})

describe('describeModelFailure (#203)', () => {
  // Joe's screenshot: "Big lunch… Jersey Mikes…" + 3 photos failed with
  // a masked JS error and a dead-end "unexpected response" banner. The
  // multimodal-aware path turns that into an actionable hint and keeps
  // the raw error for triage.
  it('THE FIX: masked JS error on a 3-image turn → actionable "one photo at a time"', () => {
    const out = describeModelFailure(
      "Cannot read properties of undefined (reading 'foo')",
      { imageCount: 3 },
    )
    expect(out.message).toBe(
      "I couldn't process those 3 photos together. Try sending one photo at a time.",
    )
    // Raw error preserved for the auto-bug report, never shown to the user.
    expect(out.diagnostic).toBe("Cannot read properties of undefined (reading 'foo')")
  })

  it('masked JS error on a single-image turn → generic message (no multi-image hint)', () => {
    const out = describeModelFailure('x is not defined', { imageCount: 1 })
    expect(out.message).toBe(UNEXPECTED_RESPONSE_MESSAGE)
    expect(out.diagnostic).toBe('x is not defined')
  })

  it('masked JS error on a text-only turn → generic message', () => {
    const out = describeModelFailure('Unexpected token < in JSON at position 0', {
      imageCount: 0,
    })
    expect(out.message).toBe(UNEXPECTED_RESPONSE_MESSAGE)
  })

  it('a REAL model error is shown verbatim even with multiple images (not masked)', () => {
    // Don't hide a genuine, actionable provider error behind the
    // multimodal hint — only the masked generic kind gets swapped.
    const out = describeModelFailure('OpenRouter 502 — provider error', { imageCount: 3 })
    expect(out.message).toBe('OpenRouter 502 — provider error.')
    expect(out.diagnostic).toBe('OpenRouter 502 — provider error')
  })

  it('always carries the raw diagnostic for triage', () => {
    expect(describeModelFailure('boom', { imageCount: 2 }).diagnostic).toBe('boom')
    expect(describeModelFailure('boom', { imageCount: 0 }).diagnostic).toBe('boom')
  })
})

describe('summarizeCompletedWork (#127)', () => {
  // Helper: build an assistant message that opens one tool call,
  // followed by its tool-result row.
  function pair(
    callId: string,
    name: string,
    resultJson: object,
  ): Array<{ role: string; content?: unknown; tool_calls?: Array<{ id: string; function: { name: string } }>; tool_call_id?: string }> {
    return [
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: callId, function: { name } }],
      },
      {
        role: 'tool',
        tool_call_id: callId,
        content: JSON.stringify(resultJson),
      },
    ]
  }

  it('summarises a single save_food_entry by Title', () => {
    const msgs = pair('c1', 'save_food_entry', { ok: true, entry: { Title: 'Chicken Burrito' } })
    const out = summarizeCompletedWork(msgs)
    expect(out.toolCount).toBe(1)
    expect(out.summary).toContain("logged 'Chicken Burrito'")
  })

  it('summarises save_food_entries with a 3-title preview + overflow count', () => {
    const msgs = pair('c1', 'save_food_entries', {
      ok: true,
      entries: [
        { Title: 'Burger' },
        { Title: 'Fries' },
        { Title: 'Coke' },
        { Title: 'Pickle' },
        { Title: 'Slaw' },
      ],
    })
    const out = summarizeCompletedWork(msgs)
    expect(out.summary).toContain("logged 5 entries ('Burger', 'Fries', 'Coke', +2 more)")
    expect(out.toolCount).toBe(1)
  })

  it('skips failed tool results', () => {
    const msgs = pair('c1', 'save_food_entry', { ok: false, error: 'rate limited' })
    const out = summarizeCompletedWork(msgs)
    expect(out.toolCount).toBe(0)
  })

  it('skips list_entries / list_saved_meals as not-actual-work', () => {
    const msgs = [
      ...pair('c1', 'list_entries', { ok: true, entries: [] }),
      ...pair('c2', 'save_food_entry', { ok: true, entry: { Title: 'Apple' } }),
    ]
    const out = summarizeCompletedWork(msgs)
    expect(out.toolCount).toBe(1)
    expect(out.summary).not.toContain('list')
    expect(out.summary).toContain("logged 'Apple'")
  })

  it('chains multiple completed actions with semicolons', () => {
    const msgs = [
      ...pair('c1', 'save_food_entry', { ok: true, entry: { Title: 'Eggs' } }),
      ...pair('c2', 'save_food_entry', { ok: true, entry: { Title: 'Toast' } }),
      ...pair('c3', 'delete_food_entry', { ok: true }),
    ]
    const out = summarizeCompletedWork(msgs)
    expect(out.toolCount).toBe(3)
    expect(out.summary).toBe(
      "So far: logged 'Eggs'; logged 'Toast'; deleted an entry.",
    )
  })

  it('returns the empty-work fallback when no tools succeeded', () => {
    const out = summarizeCompletedWork([])
    expect(out.toolCount).toBe(0)
    expect(out.summary).toMatch(/didn't finish any pieces/)
  })

  it('tolerates malformed tool content (skip + continue)', () => {
    const msgs = [
      ...pair('c1', 'save_food_entry', { ok: true, entry: { Title: 'Banana' } }),
      { role: 'tool', tool_call_id: 'c2', content: '{not-json' },
    ]
    const out = summarizeCompletedWork(msgs)
    expect(out.toolCount).toBe(1)
    expect(out.summary).toContain("logged 'Banana'")
  })
})

describe('toolCategoryForRejectionCap (#130)', () => {
  // The cap leaks Joe hit: 2 rejections on save_food_entries followed
  // by 2 fresh attempts on save_food_entry (different literal name,
  // same write operation). All writes-of-a-kind must share a counter.

  it('save singular and bulk variants map to one category', () => {
    expect(toolCategoryForRejectionCap('save_food_entry')).toBe('save_food_entry')
    expect(toolCategoryForRejectionCap('save_food_entries')).toBe('save_food_entry')
  })

  it('update singular and bulk variants map to one category', () => {
    expect(toolCategoryForRejectionCap('update_food_entry')).toBe('update_food_entry')
    expect(toolCategoryForRejectionCap('update_food_entries')).toBe('update_food_entry')
  })

  it('delete singular and bulk variants map to one category', () => {
    expect(toolCategoryForRejectionCap('delete_food_entry')).toBe('delete_food_entry')
    expect(toolCategoryForRejectionCap('delete_food_entries')).toBe('delete_food_entry')
  })

  it('unrelated tools get their own counter (literal-name passthrough)', () => {
    // Preserves the original #98 behavior for non-write tools — each
    // tool name has its own independent rejection budget.
    expect(toolCategoryForRejectionCap('list_entries')).toBe('list_entries')
    expect(toolCategoryForRejectionCap('save_meal')).toBe('save_meal')
    expect(toolCategoryForRejectionCap('log_devnote')).toBe('log_devnote')
    expect(toolCategoryForRejectionCap('web_search')).toBe('web_search')
  })

  it('counter shared across singular+bulk hits cap after 2 rejections (simulation)', () => {
    // Simulates the in-prod loop in api/chat.ts: keyed by category.
    // 2 rejections across name variants should saturate the cap.
    const rejectionsByCategory: Record<string, number> = {}
    const blockedCategories = new Set<string>()
    const REJECTION_LIMIT = 2
    const fakeRejection = (toolName: string) => {
      const cat = toolCategoryForRejectionCap(toolName)
      const count = (rejectionsByCategory[cat] ?? 0) + 1
      rejectionsByCategory[cat] = count
      if (count >= REJECTION_LIMIT) blockedCategories.add(cat)
    }
    fakeRejection('save_food_entries')
    expect(blockedCategories.has('save_food_entry')).toBe(false)
    fakeRejection('save_food_entry') // different literal name, same category
    expect(blockedCategories.has('save_food_entry')).toBe(true)
    // Both variants now see the block.
    expect(blockedCategories.has(toolCategoryForRejectionCap('save_food_entry'))).toBe(true)
    expect(blockedCategories.has(toolCategoryForRejectionCap('save_food_entries'))).toBe(true)
    // Unrelated category still free.
    expect(blockedCategories.has(toolCategoryForRejectionCap('update_food_entry'))).toBe(false)
  })
})

/**
 * Day-separation regression coverage. The original bug: rowToMessage drops
 * CreatedAt, so the model saw one flat undated stream and treated yesterday's
 * food as today's.
 *
 * The follow-up bug (Joe, 2026-08-01 — "I went a week without messaging, said
 * 'for breakfast I had an egg sandwich', and it told me I'd already had HUEL
 * for breakfast today"): marking only the FIRST user message of each day made
 * "no marker ⇒ same day as the marker above" load-bearing, and the handler
 * broke that invariant every single turn by popping the annotated current-turn
 * row and re-appending body.message raw. Every user message now carries its
 * own stamp, and markCurrentTurn stamps the appended copy.
 *
 * CreatedAt fixtures use explicit Z suffixes so the tests are deterministic
 * regardless of the machine's timezone.
 */

describe('weekdayName', () => {
  it('names a known date deterministically', () => {
    // 2026-01-01 is a Thursday (anchor); computed via UTC, no locale.
    expect(weekdayName('2026-01-01')).toBe(
      ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
        new Date(Date.UTC(2026, 0, 1)).getUTCDay()
      ],
    )
  })

  it('returns empty string for malformed input', () => {
    expect(weekdayName('not-a-date')).toBe('')
    expect(weekdayName('')).toBe('')
  })
})

describe('annotateNewDayMarkers', () => {
  const EDT = -240 // UTC-4 (parseClientNow's convention: negative west of UTC)

  const userRow = (content: string, createdUtc: string) => ({
    Role: 'user',
    Content: content,
    CreatedAt: createdUtc,
  })
  const assistantRow = (content: string, createdUtc: string) => ({
    Role: 'assistant',
    Content: content,
    CreatedAt: createdUtc,
  })

  it('flags the first user message of each local day and stamps the rest', () => {
    const rows = [
      userRow('eggs for breakfast', '2026-07-01T12:00:00Z'), // 08:00 EDT Jul 1
      assistantRow('Logged.', '2026-07-01T12:00:05Z'),
      userRow('chicken for lunch', '2026-07-01T17:00:00Z'), // same local day
      assistantRow('Logged.', '2026-07-01T17:00:05Z'),
      userRow('oatmeal', '2026-07-02T11:30:00Z'), // 07:30 EDT Jul 2 — new day
    ]
    const out = annotateNewDayMarkers(rows, EDT)
    expect(out).toHaveLength(5)
    expect(out[0].content).toBe(
      '[New day: Wednesday 2026-07-01, 08:00 local]\neggs for breakfast',
    )
    // Same day — stamped, but NOT flagged as a new day.
    expect(out[2].content).toBe('[Wednesday 2026-07-01, 13:00 local]\nchicken for lunch')
    expect(out[4].content).toBe('[New day: Thursday 2026-07-02, 07:30 local]\noatmeal')
  })

  it('leaves NO user message undated (the invariant the week-gap bug relied on)', () => {
    const rows = [
      userRow('a', '2026-07-01T12:00:00Z'),
      userRow('b', '2026-07-01T13:00:00Z'),
      userRow('c', '2026-07-01T14:00:00Z'),
    ]
    const out = annotateNewDayMarkers(rows, EDT)
    for (const m of out) {
      expect(String(m.content)).toMatch(/^\[(New day: )?\w+ \d{4}-\d{2}-\d{2}, \d{2}:\d{2} local\]\n/)
    }
  })

  it('uses the LOCAL day, not the UTC day', () => {
    // 2026-07-02T02:00Z is still 22:00 EDT on Jul 1 — same local day as the
    // first message, so no NEW-DAY flag despite the UTC date changing.
    const rows = [
      userRow('dinner', '2026-07-01T23:00:00Z'), // 19:00 EDT Jul 1
      userRow('late snack', '2026-07-02T02:00:00Z'), // 22:00 EDT Jul 1
    ]
    const out = annotateNewDayMarkers(rows, EDT)
    expect(out[0].content).toMatch(/^\[New day: \w+ 2026-07-01, 19:00 local\]/)
    expect(out[1].content).toBe('[Wednesday 2026-07-01, 22:00 local]\nlate snack')
  })

  it('records per-message day metadata for the caller', () => {
    const rows = [
      userRow('dinner', '2026-07-01T23:00:00Z'),
      assistantRow('Logged.', '2026-07-01T23:00:05Z'),
      userRow('oatmeal', '2026-07-02T11:30:00Z'),
    ]
    const meta = new Map<ORMessage, MessageDayMeta>()
    const out = annotateNewDayMarkers(rows, EDT, meta)
    expect(meta.get(out[0])?.day).toBe('2026-07-01')
    // Assistant rows are dated too, so the age cutoff can walk past them.
    expect(meta.get(out[1])?.day).toBe('2026-07-01')
    expect(meta.get(out[2])?.day).toBe('2026-07-02')
    expect(meta.get(out[2])?.localTime).toBe('07:30')
  })

  it('never marks assistant rows, even when they start a new day', () => {
    const rows = [
      userRow('pizza', '2026-07-01T23:00:00Z'),
      assistantRow('Logged (turn spilled past midnight).', '2026-07-02T04:30:00Z'), // 00:30 EDT Jul 2
      userRow('coffee', '2026-07-02T12:00:00Z'), // 08:00 EDT Jul 2
    ]
    const out = annotateNewDayMarkers(rows, EDT)
    expect(out[1].content).toBe('Logged (turn spilled past midnight).')
    expect(out[2].content).toMatch(/^\[New day: \w+ 2026-07-02, 08:00 local\]\ncoffee$/)
  })

  it('skips rows without a usable CreatedAt and does not reset the day', () => {
    const rows = [
      userRow('eggs', '2026-07-01T12:00:00Z'),
      { Role: 'user', Content: 'mystery row' }, // no CreatedAt — undatable
      userRow('toast', '2026-07-01T13:00:00Z'), // same day — stamped, not flagged
    ]
    const out = annotateNewDayMarkers(rows, EDT)
    expect(out[1].content).toBe('mystery row')
    expect(out[2].content).toBe('[Wednesday 2026-07-01, 09:00 local]\ntoast')
  })

  it('prefixes a text part when content is a parts array', () => {
    const rows = [
      {
        Role: 'user',
        Content: JSON.stringify([{ type: 'text', text: 'photo of lunch' }]),
        CreatedAt: '2026-07-01T12:00:00Z',
      },
    ]
    const out = annotateNewDayMarkers(rows, EDT)
    const content = out[0].content
    expect(Array.isArray(content)).toBe(true)
    if (Array.isArray(content)) {
      expect(content[0]).toMatchObject({ type: 'text' })
      expect((content[0] as { text: string }).text).toMatch(/^\[New day: /)
      expect(content[1]).toMatchObject({ type: 'text', text: 'photo of lunch' })
    }
  })

  it('is deterministic — same input, same output (prompt-cache stability)', () => {
    const rows = [
      userRow('eggs', '2026-07-01T12:00:00Z'),
      userRow('oatmeal', '2026-07-02T11:30:00Z'),
    ]
    const a = annotateNewDayMarkers(rows, EDT)
    const b = annotateNewDayMarkers(rows, EDT)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
  })
})

describe('dayMarkerText', () => {
  it('flags a day opener and plainly stamps a continuation', () => {
    expect(dayMarkerText('2026-07-01', '08:14', true)).toBe(
      '[New day: Wednesday 2026-07-01, 08:14 local]',
    )
    expect(dayMarkerText('2026-07-01', '12:40', false)).toBe(
      '[Wednesday 2026-07-01, 12:40 local]',
    )
  })

  it('degrades to the date alone when the clock is unavailable', () => {
    expect(dayMarkerText('2026-07-01', '', true)).toBe('[New day: Wednesday 2026-07-01]')
  })
})

/**
 * markCurrentTurn — the actual regression. body.message is re-appended RAW
 * after the annotated copy is popped with the trailing users, so before this
 * the one message the model is answering was the ONLY undated message in the
 * transcript, sitting directly beneath a marker that could be a week old.
 */
describe('markCurrentTurn', () => {
  const EDT = -240
  const userRow = (content: string, createdUtc: string) => ({
    Role: 'user',
    Content: content,
    CreatedAt: createdUtc,
  })

  const build = (rows: Record<string, unknown>[]) => {
    const meta = new Map<ORMessage, MessageDayMeta>()
    const history = annotateNewDayMarkers(rows, EDT, meta)
    return { history, meta }
  }

  it('flags a NEW day when the previous user message is from a week ago', () => {
    const { history, meta } = build([userRow('huel for breakfast', '2026-07-24T12:00:00Z')])
    const current: ORMessage = { role: 'user', content: 'For breakfast I had an egg sandwich' }
    const out = markCurrentTurn(current, history, meta, '2026-08-01', '09:12')
    expect(out.content).toBe(
      '[New day: Saturday 2026-08-01, 09:12 local]\nFor breakfast I had an egg sandwich',
    )
  })

  it('does NOT flag a new day for a second message the same day', () => {
    const { history, meta } = build([userRow('coffee', '2026-08-01T12:00:00Z')]) // 08:00 EDT
    const current: ORMessage = { role: 'user', content: 'and a bagel' }
    const out = markCurrentTurn(current, history, meta, '2026-08-01', '09:12')
    expect(out.content).toBe('[Saturday 2026-08-01, 09:12 local]\nand a bagel')
  })

  it('never mutates the original message (persist path + client echo)', () => {
    const { history, meta } = build([userRow('huel', '2026-07-24T12:00:00Z')])
    const current: ORMessage = { role: 'user', content: 'egg sandwich' }
    markCurrentTurn(current, history, meta, '2026-08-01', '09:12')
    expect(current.content).toBe('egg sandwich')
  })

  it('stamps a parts-array message without disturbing its image parts', () => {
    const { history, meta } = build([])
    const current: ORMessage = {
      role: 'user',
      content: [
        { type: 'text', text: 'what is this' },
        { type: 'image_url', image_url: { url: 'https://example.test/a.jpg' } },
      ],
    }
    const out = markCurrentTurn(current, history, meta, '2026-08-01', '09:12')
    expect(Array.isArray(out.content)).toBe(true)
    if (Array.isArray(out.content)) {
      expect(out.content).toHaveLength(3)
      expect((out.content[0] as { text: string }).text).toMatch(/^\[New day: /)
      expect(out.content[2]).toMatchObject({ type: 'image_url' })
    }
  })

  it('is a no-op without a usable client date', () => {
    const { history, meta } = build([])
    const current: ORMessage = { role: 'user', content: 'hi' }
    expect(markCurrentTurn(current, history, meta, '', '09:12')).toBe(current)
  })
})

/**
 * staleHistorySplit — the AGE cap on verbatim context. MAX_USER_TURNS is
 * purely positional, so six turns from last week occupy the immediately-
 * preceding conversational slot and read as live. Stale turns survive as
 * DATE-STAMPED prose in the compaction summary instead.
 */
describe('staleHistorySplit', () => {
  const msg = (role: ORMessage['role'], text: string): ORMessage => ({ role, content: text })
  const metaFor = (pairs: Array<[ORMessage, string]>) => {
    const m = new Map<ORMessage, MessageDayMeta>()
    for (const [k, day] of pairs) m.set(k, { day, localTime: '12:00' })
    return m
  }

  it('drops everything older than the cutoff day', () => {
    const a = msg('user', 'week-old')
    const b = msg('assistant', 'week-old reply')
    const c = msg('user', 'yesterday')
    const current = msg('user', 'today')
    const messages = [a, b, c, current]
    const meta = metaFor([
      [a, '2026-07-24'],
      [b, '2026-07-24'],
      [c, '2026-07-31'],
    ])
    expect(staleHistorySplit(messages, meta, '2026-07-31')).toBe(2)
  })

  it('keeps everything when nothing predates the cutoff', () => {
    const a = msg('user', 'today')
    const meta = metaFor([[a, '2026-08-01']])
    expect(staleHistorySplit([a], meta, '2026-07-31')).toBe(0)
  })

  it('stops at an undatable message rather than dropping blindly', () => {
    const a = msg('user', 'week-old')
    const mystery = msg('user', 'no CreatedAt')
    const c = msg('user', 'week-old too')
    const meta = metaFor([
      [a, '2026-07-24'],
      [c, '2026-07-24'],
    ])
    expect(staleHistorySplit([a, mystery, c], meta, '2026-07-31')).toBe(1)
  })

  it('is inert without a cutoff', () => {
    const a = msg('user', 'x')
    expect(staleHistorySplit([a], metaFor([[a, '2020-01-01']]), '')).toBe(0)
  })
})

/**
 * The markers are app plumbing, not the user's words — the #88/#97 guardrail
 * token-matches proposed entry titles against what the user actually said, and
 * the #105 casual detector measures message length. Both must see raw text.
 */
describe('stripDayMarkers', () => {
  it('removes a new-day marker', () => {
    expect(stripDayMarkers('[New day: Saturday 2026-08-01, 09:12 local]\negg sandwich')).toBe(
      'egg sandwich',
    )
  })

  it('removes a same-day marker', () => {
    expect(stripDayMarkers('[Saturday 2026-08-01, 09:12 local]\negg sandwich')).toBe('egg sandwich')
  })

  it('removes a clock-less marker', () => {
    expect(stripDayMarkers('[New day: Saturday 2026-08-01]\negg sandwich')).toBe('egg sandwich')
  })

  it('leaves unmarked text alone, including unrelated brackets', () => {
    expect(stripDayMarkers('egg sandwich')).toBe('egg sandwich')
    expect(stripDayMarkers('[not a marker] egg sandwich')).toBe('[not a marker] egg sandwich')
  })
})

/**
 * Token-audit-v2 — the compaction summarizer's input bound. The audit
 * found the summarizer had been dead (MODEL_TIERS ReferenceError) and
 * that naively fixing it would ship the whole ~200K-token dropped slice
 * to Haiku. boundOlderForSummary caps the slice on a tool-pair-safe
 * boundary.
 */
describe('boundOlderForSummary', () => {
  const user = (text: string): ORMessage => ({ role: 'user', content: text })
  const assistantWithTool = (id: string): ORMessage => ({
    role: 'assistant',
    content: null,
    tool_calls: [{ id, type: 'function', function: { name: 'save_food_entry', arguments: '{}' } }],
  })
  const toolResult = (id: string): ORMessage => ({ role: 'tool', content: 'ok', tool_call_id: id })

  it('returns the array unchanged when at or under the cap', () => {
    const older = [user('a'), user('b')]
    expect(boundOlderForSummary(older, 2)).toBe(older)
  })

  it('keeps only the most recent messages when over the cap', () => {
    const older = Array.from({ length: 100 }, (_, i) => user(`m${i}`))
    const out = boundOlderForSummary(older, 40)
    expect(out).toHaveLength(40)
    expect(out[0]).toEqual(user('m60'))
    expect(out[out.length - 1]).toEqual(user('m99'))
  })

  it('never starts the slice with an orphaned tool result', () => {
    // Layout: ..., user, assistant(tool_calls), tool, user — cap of 3
    // would naively cut between assistant and tool. The safe split must
    // push past the orphan.
    const older = [
      user('old-1'),
      user('old-2'),
      assistantWithTool('t1'),
      toolResult('t1'),
      user('new'),
    ]
    const out = boundOlderForSummary(older, 3)
    expect(out[0].role).not.toBe('tool')
    for (const [i, m] of out.entries()) {
      if (m.role === 'tool') {
        const prev = out[i - 1]
        expect(prev?.role === 'assistant' && (prev.tool_calls?.length ?? 0) > 0 || out[i - 1]?.role === 'tool').toBe(true)
      }
    }
  })

  it('handles a slice that is entirely one giant tool loop', () => {
    const older: ORMessage[] = [user('start')]
    for (let i = 0; i < 30; i++) {
      older.push(assistantWithTool(`t${i}`), toolResult(`t${i}`))
    }
    const out = boundOlderForSummary(older, 10)
    expect(out.length).toBeGreaterThan(0)
    expect(out[0].role).not.toBe('tool')
  })
})

/**
 * Token-audit-v2 — the moving tail cache breakpoint. The critical
 * property is COPY-ON-WRITE: `conversation` objects are shared with the
 * client payload and the persist path, so markers must exist ONLY on
 * the per-request copies (the verifier traced marker leakage into
 * newMessages / the data-URL persist fallback as the failure mode).
 */
describe('withTailCacheMarker', () => {
  const hasMarker = (m: ORMessage): boolean =>
    Array.isArray(m.content) &&
    m.content.some((p) => p.type === 'text' && 'cache_control' in p && p.cache_control != null)

  it('marks a string user tail by converting it to a single marked text part', () => {
    const tail: ORMessage = { role: 'user', content: 'eggs and toast' }
    const out = withTailCacheMarker([{ role: 'assistant', content: 'hi' }, tail])
    const marked = out[out.length - 1]
    expect(hasMarker(marked)).toBe(true)
    expect(Array.isArray(marked.content) && marked.content[0]).toMatchObject({
      type: 'text',
      text: 'eggs and toast',
      cache_control: { type: 'ephemeral' },
    })
    // 5m default TTL — no ttl field (1.25x write vs 2x for 1h).
    const part = (marked.content as Array<{ cache_control?: { ttl?: string } }>)[0]
    expect(part.cache_control?.ttl).toBeUndefined()
  })

  it('marks a tool-result tail (the round-2+ case)', () => {
    const tail: ORMessage = { role: 'tool', content: '{"ok":true}', tool_call_id: 't1' }
    const out = withTailCacheMarker([tail])
    expect(hasMarker(out[0])).toBe(true)
    expect(out[0].tool_call_id).toBe('t1')
  })

  it('NEVER mutates the input array or its messages (copy-on-write)', () => {
    const tail: ORMessage = { role: 'user', content: 'pizza' }
    const partsTail: ORMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'photo of lunch' }, { type: 'image_url', image_url: { url: 'https://x/y.jpg' } }],
    }
    for (const t of [tail, partsTail]) {
      const conversation = [{ role: 'assistant' as const, content: 'prior' }, t]
      const before = JSON.stringify(conversation)
      withTailCacheMarker(conversation)
      expect(JSON.stringify(conversation)).toBe(before)
    }
    // The tail object itself keeps its original shape (string stays string).
    expect(typeof tail.content).toBe('string')
  })

  it('marks only the LAST text part when the tail has mixed parts', () => {
    const out = withTailCacheMarker([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'first' },
          { type: 'image_url', image_url: { url: 'https://x/y.jpg' } },
          { type: 'text', text: 'second' },
        ],
      },
    ])
    const parts = out[0].content as Array<{ type: string; cache_control?: unknown }>
    expect(parts[0].cache_control).toBeUndefined()
    expect(parts[2].cache_control).toBeDefined()
  })

  it('never marks an assistant tail (loop-exit shape, string stays untouched)', () => {
    const messages: ORMessage[] = [{ role: 'assistant', content: 'done!' }]
    const out = withTailCacheMarker(messages)
    expect(out).toBe(messages)
    expect(typeof out[0].content).toBe('string')
  })

  it('skips unmarkable tails: photo-only, empty string, null content', () => {
    const photoOnly: ORMessage = {
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: 'https://x/y.jpg' } }],
    }
    for (const m of [photoOnly, { role: 'user' as const, content: '' }, { role: 'user' as const, content: null }]) {
      const messages = [m]
      expect(withTailCacheMarker(messages)).toBe(messages)
    }
    expect(withTailCacheMarker([])).toEqual([])
  })

  it('produces exactly one marker per request (breakpoint budget)', () => {
    const conversation: ORMessage[] = [
      { role: 'user', content: 'log eggs' },
      { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'save_food_entry', arguments: '{}' } }] },
      { role: 'tool', content: 'ok', tool_call_id: 't1' },
    ]
    // Simulate two consecutive rounds re-assembling from the same shared
    // conversation — each request must carry exactly one marker.
    for (let i = 0; i < 2; i++) {
      const out = withTailCacheMarker(conversation)
      expect(out.filter(hasMarker)).toHaveLength(1)
      expect(hasMarker(out[out.length - 1])).toBe(true)
    }
  })
})
