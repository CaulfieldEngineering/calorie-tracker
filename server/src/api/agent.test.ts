import { describe, it, expect, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { agentAuth, buildAgentCreate, buildAgentPatch, isAgentRow, isMissingSourceColumn } from './agent'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')

describe('agentAuth', () => {
  afterEach(() => {
    delete process.env.CLAUDE_AGENT_TOKEN_SHA256
  })

  it('is "none" without the header, so app requests are untouched', () => {
    expect(agentAuth({ headers: {} })).toBe('none')
    expect(agentAuth({ headers: { authorization: 'Bearer abc' } })).toBe('none')
  })

  it('accepts the token whose hash is configured and rejects others', () => {
    process.env.CLAUDE_AGENT_TOKEN_SHA256 = hash('right-token')
    expect(agentAuth({ headers: { 'x-agent-token': 'right-token' } })).toBe('ok')
    expect(agentAuth({ headers: { 'x-agent-token': 'wrong-token' } })).toBe('bad')
  })
})

describe('buildAgentCreate', () => {
  const base = {
    title: 'Overnight Oats',
    meal: 'Breakfast',
    calories: 420,
    protein_g: 20,
    carbs_g: 55,
    fat_g: 12,
    datetime: '2026-10-27T08:00:00-04:00',
  }

  it('maps to the same columns the chat tool writes, in UTC, stamped Source=claude', () => {
    const r = buildAgentCreate(base)
    expect(r.errors).toBeUndefined()
    expect(r.fields).toMatchObject({
      Title: 'Overnight Oats',
      Description: '**Overnight Oats**',
      Meal: 'Breakfast',
      Calories: 420,
      Protein_g: 20,
      Carbs_g: 55,
      Fat_g: 12,
      AI_Confidence: 'medium',
      DateTime: '2026-10-27T12:00:00+00:00',
      Source: 'claude',
    })
  })

  it('rejects a naive datetime and a bad meal', () => {
    const r = buildAgentCreate({ ...base, datetime: '2026-10-27 08:00:00', meal: 'Brunch' })
    expect(r.errors?.join(' ')).toMatch(/datetime/)
    expect(r.errors).toContain('meal')
  })

  it('serializes citations like the chat tool', () => {
    const r = buildAgentCreate({ ...base, citations: [{ tier: 4, title: 'USDA FDC' }] })
    const cites = JSON.parse(r.fields?.Citations as string)
    expect(cites[0]).toEqual({ tier: 4, title: 'USDA FDC' })
    expect(cites[1].source_type).toBe('claude-agent')
    expect(isAgentRow({ Citations: r.fields?.Citations })).toBe(true)
    expect(isAgentRow({ Source: 'claude' })).toBe(true)
    expect(isAgentRow({ Citations: JSON.stringify([{ tier: 3, title: 'x' }]) })).toBe(false)
    expect(isAgentRow({})).toBe(false)
  })
})

describe('buildAgentPatch', () => {
  it('only maps known fields and cannot touch Source', () => {
    const r = buildAgentPatch({ calories: 500, Source: null, source: 'x', citations: [] })
    expect(r.fields).toEqual({ Calories: 500 })
  })

  it('rejects an empty patch', () => {
    expect(buildAgentPatch({}).errors).toEqual(['nothing to update'])
  })
})

it('isMissingSourceColumn recognizes the PostgREST error', () => {
  expect(
    isMissingSourceColumn(new Error(`Supabase create 400: {"code":"PGRST204","message":"Could not find the 'Source' column of 'FoodEntries' in the schema cache"}`)),
  ).toBe(true)
  expect(isMissingSourceColumn(new Error('Supabase create 500: boom'))).toBe(false)
})
