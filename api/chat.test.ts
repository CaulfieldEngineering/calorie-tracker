import { describe, it, expect } from 'vitest'
import { friendlyifyModelError, isCasualUserMessage } from './chat'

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
