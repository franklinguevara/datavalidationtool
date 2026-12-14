import { describe, expect, it } from 'vitest';
import { columnsOverlap, compileScope, scopeCovers, scopeMatches, wildcardMatch } from './scope';
import type { ClassifiableDefect, RuleScope } from './types';

const vm = (column: string, s: string | null = 'a', t: string | null = 'b'): ClassifiableDefect => ({
  type: 'VALUE_MISMATCH',
  column,
  sourceValue: s,
  targetValue: t,
});
const missing: ClassifiableDefect = { type: 'MISSING_IN_TARGET', column: null, sourceValue: null, targetValue: null };
const schema: ClassifiableDefect = { type: 'SCHEMA_MISMATCH', column: 'phone', sourceValue: 'phone', targetValue: null };
const m = (when: RuleScope, check: string, d: ClassifiableDefect) => scopeMatches(compileScope(when), check, d);

describe('wildcards', () => {
  it('matches * anywhere, anchored, case per flag', () => {
    expect(wildcardMatch('*_phone', 'home_phone', true)).toBe(true);
    expect(wildcardMatch('*_phone', 'HOME_PHONE', true)).toBe(true);
    expect(wildcardMatch('*_phone', 'phone', true)).toBe(false);
    expect(wildcardMatch('*', '', true)).toBe(true);
    expect(wildcardMatch('tx_*_daily', 'tx_fuel_daily', false)).toBe(true);
    expect(wildcardMatch('Tx_*', 'tx_fuel', false)).toBe(false);
    expect(wildcardMatch('a.b', 'axb', false)).toBe(false); // regex chars are literal
    expect(wildcardMatch('a(1)', 'a(1)', false)).toBe(true);
  });
});

describe('scope matching (§6.2)', () => {
  it('empty scope matches everything', () => {
    expect(m({}, 'c', vm('x'))).toBe(true);
    expect(m({}, 'c', missing)).toBe(true);
  });

  it('checks: wildcards, case-sensitive', () => {
    expect(m({ checks: ['tax_*'] }, 'tax_lines', vm('x'))).toBe(true);
    expect(m({ checks: ['tax_*'] }, 'TAX_lines', vm('x'))).toBe(false);
    expect(m({ checks: ['a', 'b'] }, 'b', vm('x'))).toBe(true);
  });

  it('columns: wildcards, case-insensitive', () => {
    expect(m({ columns: ['Phone', '*_phone'] }, 'c', vm('PHONE'))).toBe(true);
    expect(m({ columns: ['Phone', '*_phone'] }, 'c', vm('Cell_Phone'))).toBe(true);
    expect(m({ columns: ['phone'] }, 'c', vm('phones'))).toBe(false);
  });

  it('all given keys must match', () => {
    const w: RuleScope = { checks: ['tx'], columns: ['amt'] };
    expect(m(w, 'tx', vm('amt'))).toBe(true);
    expect(m(w, 'other', vm('amt'))).toBe(false);
    expect(m(w, 'tx', vm('qty'))).toBe(false);
  });

  it('defect_types', () => {
    expect(m({ defect_types: ['MISSING_IN_TARGET'] }, 'c', missing)).toBe(true);
    expect(m({ defect_types: ['MISSING_IN_SOURCE'] }, 'c', missing)).toBe(false);
    expect(m({ defect_types: ['VALUE_MISMATCH'] }, 'c', vm('x'))).toBe(true);
  });

  it('non-value differences skip column-scoped rules unless the type is named', () => {
    expect(m({ columns: ['phone'] }, 'c', missing)).toBe(false);
    expect(m({ columns: ['phone'] }, 'c', schema)).toBe(false);
    expect(m({ columns: ['phone'], defect_types: ['SCHEMA_MISMATCH'] }, 'c', schema)).toBe(true);
    expect(m({ columns: ['email'], defect_types: ['SCHEMA_MISMATCH'] }, 'c', schema)).toBe(false);
    // missing rows have no column: naming the type is enough
    expect(m({ columns: ['phone'], defect_types: ['MISSING_IN_TARGET'] }, 'c', missing)).toBe(true);
    expect(m({ checks: ['c'] }, 'c', missing)).toBe(true);
  });

  it('source_matches / target_matches test the raw values; null never matches', () => {
    expect(m({ source_matches: '^\\d{3}-' }, 'c', vm('x', '555-1', '5551'))).toBe(true);
    expect(m({ source_matches: '^\\d{3}-' }, 'c', vm('x', '5551', '555-1'))).toBe(false);
    expect(m({ target_matches: '^$' }, 'c', vm('x', 'a', ''))).toBe(true);
    expect(m({ target_matches: '.*' }, 'c', vm('x', 'a', null))).toBe(false);
    expect(m({ source_matches: 'a', target_matches: 'b' }, 'c', vm('x', 'a', 'b'))).toBe(true);
  });
});

describe('scope coverage (shadowing)', () => {
  it('missing key = wider', () => {
    expect(scopeCovers({}, { columns: ['a'] })).toBe(true);
    expect(scopeCovers({ columns: ['a'] }, {})).toBe(false);
  });
  it('patterns cover names and narrower patterns', () => {
    expect(scopeCovers({ columns: ['*_phone', 'x'] }, { columns: ['HOME_phone', 'X'] })).toBe(true);
    expect(scopeCovers({ columns: ['*_phone'] }, { columns: ['*_phone'] })).toBe(true);
    expect(scopeCovers({ columns: ['a'] }, { columns: ['a', 'b'] })).toBe(false);
    expect(scopeCovers({ checks: ['T*'] }, { checks: ['t1'] })).toBe(false);
  });
  it('defect types and regexes', () => {
    expect(scopeCovers({ defect_types: ['MISSING_IN_TARGET', 'MISSING_IN_SOURCE'] }, { defect_types: ['MISSING_IN_TARGET'], checks: ['x'] })).toBe(true);
    expect(scopeCovers({ defect_types: ['MISSING_IN_TARGET'] }, { defect_types: ['MISSING_IN_TARGET', 'MISSING_IN_SOURCE'] })).toBe(false);
    expect(scopeCovers({ source_matches: 'a' }, { source_matches: 'a', columns: ['x'] })).toBe(true);
    expect(scopeCovers({ source_matches: 'a' }, { source_matches: 'b' })).toBe(false);
  });
  it('a column-only rule does not cover a rule naming non-value types', () => {
    expect(scopeCovers({ columns: ['a'] }, { columns: ['a'], defect_types: ['SCHEMA_MISMATCH'] })).toBe(false);
    expect(scopeCovers({ columns: ['a'] }, { columns: ['a'], defect_types: ['VALUE_MISMATCH'] })).toBe(true);
  });
  it('columnsOverlap', () => {
    expect(columnsOverlap(['a', 'b'], ['B'])).toBe(true);
    expect(columnsOverlap(['*_cost'], ['fuel_cost'])).toBe(true);
    expect(columnsOverlap(['fuel_cost'], ['*_cost'])).toBe(true);
    expect(columnsOverlap(['a'], ['b'])).toBe(false);
    expect(columnsOverlap(undefined, ['b'])).toBe(false);
  });
});
