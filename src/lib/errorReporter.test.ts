import { describe, it, expect } from 'vitest'
import { signatureStem, sanitizeDetail } from './errorReporter'

/**
 * Regression coverage for the auto-report dedupe signature (#79) and
 * sanitization (#83 batch 3 security).
 *
 * The bugs we're guarding against:
 *  - signatureStem returning different strings for the same logical
 *    error (e.g. NocoDB request ids changing per retry)
 *  - sanitizeDetail letting raw user message content / data URLs /
 *    long strings through into the NocoDB description
 */

describe('signatureStem', () => {
  it('collapses request-id hex into a stable signature', () => {
    const a = signatureStem(
      'chat (413): Request Entity Too Large FUNCTION_PAYLOAD_TOO_LARGE iad1::74vd7-1778199328575-ced0ad8b5920',
    )
    const b = signatureStem(
      'chat (413): Request Entity Too Large FUNCTION_PAYLOAD_TOO_LARGE iad1::99zzz-1799999999999-aaaaaaaaaaaa',
    )
    expect(a).toBe(b)
  })

  it('collapses digit runs (counts, sizes) so retry burst dedupes', () => {
    const a = signatureStem('save_food_entry (500): NocoDB create 429: Too Many Requests after 4 retries')
    const b = signatureStem('save_food_entry (500): NocoDB create 429: Too Many Requests after 7 retries')
    expect(a).toBe(b)
  })

  it('is lowercase and bounded', () => {
    const s = signatureStem('A '.repeat(200))
    expect(s).toBe(s.toLowerCase())
    expect(s.length).toBeLessThanOrEqual(80)
  })

  it('different error families produce different stems', () => {
    const a = signatureStem('chat (413): Request Entity Too Large')
    const b = signatureStem('chat (400): assistant message prefill not supported')
    expect(a).not.toBe(b)
  })
})

describe('sanitizeDetail', () => {
  it('passes safe keys through unchanged at full length', () => {
    const longModel = 'anthropic/claude-sonnet-4.6-extra-long-name-' + 'x'.repeat(100)
    const out = sanitizeDetail({
      flow: 'chat-call',
      stage: 'thrown',
      model: longModel,
      attachmentCount: 11,
    })
    expect(out.flow).toBe('chat-call')
    expect(out.stage).toBe('thrown')
    expect(out.model).toBe(longModel)
    expect(out.attachmentCount).toBe(11)
  })

  it('strips http(s) URLs from non-safe keys', () => {
    const out = sanitizeDetail({
      somefield: 'click https://nocodb.example.com/api/v2/secret/abc',
    })
    expect(out.somefield).toContain('[url redacted]')
    expect(out.somefield).not.toContain('nocodb.example.com')
  })

  it('strips data:image base64 from non-safe keys', () => {
    const data = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ' + 'A'.repeat(100)
    const out = sanitizeDetail({ preview: `attached: ${data}` })
    expect(out.preview).toContain('[image redacted]')
    expect(out.preview).not.toContain('base64,')
  })

  it('trims long strings on non-safe keys', () => {
    const long = 'x'.repeat(1000)
    const out = sanitizeDetail({ note: long })
    expect((out.note as string).length).toBeLessThanOrEqual(200)
  })

  it('preserves numbers, booleans, null', () => {
    const out = sanitizeDetail({
      count: 42,
      active: true,
      missing: null,
    })
    expect(out.count).toBe(42)
    expect(out.active).toBe(true)
    expect(out.missing).toBe(null)
  })

  it('stringifies + sanitizes nested objects as a backstop', () => {
    const out = sanitizeDetail({
      nested: { url: 'https://leak.example/secret', big: 'x'.repeat(500) },
    })
    expect(typeof out.nested).toBe('string')
    expect(out.nested).not.toContain('leak.example')
    expect((out.nested as string).length).toBeLessThanOrEqual(200)
  })
})
