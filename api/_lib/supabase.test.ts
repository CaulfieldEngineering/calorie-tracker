import { describe, it, expect } from 'vitest'
import { parseNocoWhere, translateSort } from './supabase'

/**
 * Regression coverage for the NocoDB-where-string → PostgREST
 * translator and the sort translator (#112). These are the
 * adapter's most regression-sensitive functions — a wrong
 * translation here would either reject queries or return wrong
 * rows. Every where-string shape currently used in the codebase
 * is covered.
 */

describe('parseNocoWhere', () => {
  it('returns empty for empty input', () => {
    expect(parseNocoWhere('')).toEqual([])
  })

  it('parses a single (Col,eq,Val) clause', () => {
    expect(parseNocoWhere('(Id,eq,5)')).toEqual([
      { col: 'Id', op: 'eq', val: '5' },
    ])
  })

  it('maps NocoDB ops to PostgREST ops', () => {
    expect(parseNocoWhere('(Id,ge,1)')).toEqual([{ col: 'Id', op: 'gte', val: '1' }])
    expect(parseNocoWhere('(Id,le,10)')).toEqual([{ col: 'Id', op: 'lte', val: '10' }])
    expect(parseNocoWhere('(Title,like,Burrito)')).toEqual([
      { col: 'Title', op: 'like', val: 'Burrito' },
    ])
  })

  it('handles the exactDate sub-op (DateTime range filter)', () => {
    const out = parseNocoWhere(
      '(DateTime,ge,exactDate,2026-05-21)~and(DateTime,le,exactDate,2026-05-22)',
    )
    expect(out).toEqual([
      { col: 'DateTime', op: 'gte', val: '2026-05-21' },
      { col: 'DateTime', op: 'lte', val: '2026-05-22' },
    ])
  })

  it('joins multiple ~and clauses', () => {
    expect(parseNocoWhere('(Status,eq,open)~and(Type,eq,bug)')).toEqual([
      { col: 'Status', op: 'eq', val: 'open' },
      { col: 'Type', op: 'eq', val: 'bug' },
    ])
  })

  it('skips malformed clauses without crashing', () => {
    expect(parseNocoWhere('(broken')).toEqual([])
    expect(parseNocoWhere('(too,few)')).toEqual([])
  })
})

describe('translateSort', () => {
  it('returns empty string for empty input', () => {
    expect(translateSort('')).toBe('')
  })

  it('translates ascending column', () => {
    expect(translateSort('Id')).toBe('Id.asc')
  })

  it('translates descending column', () => {
    expect(translateSort('-DateTime')).toBe('DateTime.desc')
  })

  it('translates multiple sort keys', () => {
    expect(translateSort('-CreatedAt,Id')).toBe('CreatedAt.desc,Id.asc')
  })

  it('handles whitespace and empty segments', () => {
    expect(translateSort('-CreatedAt, Id')).toBe('CreatedAt.desc,Id.asc')
    expect(translateSort('-CreatedAt,,Id')).toBe('CreatedAt.desc,Id.asc')
  })
})
