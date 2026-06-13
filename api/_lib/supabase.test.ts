import { describe, it, expect } from 'vitest'
import { expandExactDateBoundary, parseNocoWhere, translateSort } from './supabase'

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

  it('expands exactDate boundaries (#131) so the upper bound covers the full day', () => {
    // The Joe-pot-roast regression: was emitting bare YYYY-MM-DD
    // which PostgREST treats as midnight UTC, dropping entries
    // logged 0–24h into the upper-bound day. Now the lower bound
    // pins to start-of-day and the upper bound pins to end-of-day.
    const out = parseNocoWhere(
      '(DateTime,ge,exactDate,2026-05-21)~and(DateTime,le,exactDate,2026-05-22)',
    )
    expect(out).toEqual([
      { col: 'DateTime', op: 'gte', val: '2026-05-21T00:00:00+00:00' },
      { col: 'DateTime', op: 'lte', val: '2026-05-22T23:59:59.999+00:00' },
    ])
  })

  it('lt + exactDate pins to start-of-day (strictly-before-this-day semantics)', () => {
    const out = parseNocoWhere('(DateTime,lt,exactDate,2026-05-22)')
    expect(out).toEqual([
      { col: 'DateTime', op: 'lt', val: '2026-05-22T00:00:00+00:00' },
    ])
  })

  it('gt + exactDate pins to end-of-day (strictly-after-this-day semantics)', () => {
    const out = parseNocoWhere('(DateTime,gt,exactDate,2026-05-22)')
    expect(out).toEqual([
      { col: 'DateTime', op: 'gt', val: '2026-05-22T23:59:59.999+00:00' },
    ])
  })

  it('leaves non-date values untouched even when sub-op slot is misused', () => {
    // Sanity check: parser shouldn't try to date-expand a non-YYYY-MM-DD
    // value that somehow lands in the exactDate slot.
    const out = parseNocoWhere('(DateTime,le,exactDate,not-a-date)')
    expect(out).toEqual([
      { col: 'DateTime', op: 'lte', val: 'not-a-date' },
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

describe('expandExactDateBoundary (#131)', () => {
  it('ge / gte → start of day', () => {
    expect(expandExactDateBoundary('gte', '2026-06-13')).toBe('2026-06-13T00:00:00+00:00')
  })

  it('le / lte → end of day with millisecond precision', () => {
    expect(expandExactDateBoundary('lte', '2026-06-13')).toBe('2026-06-13T23:59:59.999+00:00')
  })

  it('lt → start of day (strictly before this calendar day)', () => {
    expect(expandExactDateBoundary('lt', '2026-06-13')).toBe('2026-06-13T00:00:00+00:00')
  })

  it('gt → end of day (strictly after this calendar day)', () => {
    expect(expandExactDateBoundary('gt', '2026-06-13')).toBe('2026-06-13T23:59:59.999+00:00')
  })

  it('unknown ops fall back to start of day', () => {
    expect(expandExactDateBoundary('eq', '2026-06-13')).toBe('2026-06-13T00:00:00+00:00')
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
