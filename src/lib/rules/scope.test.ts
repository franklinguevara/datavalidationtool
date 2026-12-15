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

describe('missing rows: columns + source_matches / target_matches test the row (D-142)', () => {
  const lost = (row: Record<string, string | null>, type = 'MISSING_IN_TARGET'): ClassifiableDefect => ({ type, column: null, sourceValue: null, targetValue: null, key: { ascend_id: '7' }, row });
  const recent = { defect_types: ['MISSING_IN_TARGET'], columns: ['sync_age'], source_matches: '^within_60m$' };
  it('a source-side missing row matches on the named column of its row', () => {
    expect(m(recent, 'c', lost({ ascend_id: '7', SYNC_AGE: 'within_60m' }))).toBe(true); // column names case-insensitive
    expect(m(recent, 'c', lost({ ascend_id: '7', sync_age: 'overdue' }))).toBe(false);
    expect(m(recent, 'c', lost({ ascend_id: '7', sync_age: null }))).toBe(false);
    expect(m(recent, 'c', lost({ ascend_id: '7' }))).toBe(false); // column not in the row
  });
  it('wildcards: any named column may match', () => {
    expect(m({ defect_types: ['MISSING_IN_TARGET'], columns: ['*_age'], source_matches: '^within' }, 'c', lost({ sync_age: 'within_60m' }))).toBe(true);
  });
  it('the row belongs to one side: MISSING_IN_TARGET rows answer source_matches, MISSING_IN_SOURCE rows target_matches', () => {
    expect(m({ defect_types: ['MISSING_IN_TARGET'], columns: ['sync_age'], target_matches: '.*' }, 'c', lost({ sync_age: 'x' }))).toBe(false);
    expect(m({ defect_types: ['MISSING_IN_SOURCE'], columns: ['state'], target_matches: '^retired$' }, 'c', lost({ state: 'retired' }, 'MISSING_IN_SOURCE'))).toBe(true);
    expect(m({ defect_types: ['MISSING_IN_SOURCE'], columns: ['state'], source_matches: '.*' }, 'c', lost({ state: 'retired' }, 'MISSING_IN_SOURCE'))).toBe(false);
  });
  it('without columns, or without a row, a regex still never matches a missing row (unchanged)', () => {
    expect(m({ defect_types: ['MISSING_IN_TARGET'], source_matches: '.*' }, 'c', lost({ sync_age: 'x' }))).toBe(false);
    expect(m(recent, 'c', missing)).toBe(false);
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

describe('keys scope (D-116: migrated Phase 2 acceptance rules for one row)', () => {
  const keyed = (key: Record<string, string | null> | null, column = 'balance'): ClassifiableDefect => ({ ...vm(column), key });
  const when: RuleScope = { checks: ['c'], defect_types: ['VALUE_MISMATCH'], columns: ['balance'], keys: [{ id: '42', region: 'US' }] };

  it('matches only a defect whose key equals one listed key, whatever the key order', () => {
    expect(m(when, 'c', keyed({ region: 'US', id: '42' }))).toBe(true);
    expect(m(when, 'c', keyed({ id: '43', region: 'US' }))).toBe(false);
    expect(m(when, 'c', keyed({ id: '42' }))).toBe(false);
    expect(m({ keys: [{ id: '1' }, { id: '2' }] }, 'c', keyed({ id: '2' }))).toBe(true);
  });

  it('values compare as written: "42" is not 42, null matches null', () => {
    expect(m({ keys: [{ id: '042' }] }, 'c', keyed({ id: '42' }))).toBe(false);
    expect(m({ keys: [{ id: null }] }, 'c', keyed({ id: null }))).toBe(true);
  });

  it('a defect without a key (keyless check, row count) never matches a keys scope', () => {
    expect(m({ keys: [{ id: '42' }] }, 'c', keyed(null))).toBe(false);
    expect(m({ keys: [{ id: '42' }] }, 'c', vm('balance'))).toBe(false);
  });

  it('missing rows match by key when their type is named', () => {
    const miss: ClassifiableDefect = { ...missing, key: { id: '42' } };
    expect(m({ defect_types: ['MISSING_IN_TARGET'], keys: [{ id: '42' }] }, 'c', miss)).toBe(true);
  });

  it('scopeCovers: a keys scope covers only narrower key lists; no keys covers any', () => {
    expect(scopeCovers({ checks: ['c'] }, { checks: ['c'], keys: [{ id: '1' }] })).toBe(true);
    expect(scopeCovers({ keys: [{ id: '1' }, { id: '2' }] }, { keys: [{ id: '2' }] })).toBe(true);
    expect(scopeCovers({ keys: [{ id: '1' }] }, { keys: [{ id: '2' }] })).toBe(false);
    expect(scopeCovers({ keys: [{ id: '1' }] }, {})).toBe(false);
  });
});
