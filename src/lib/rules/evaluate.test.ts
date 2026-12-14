import { describe, expect, it } from 'vitest';
import { classify, classifyDefect } from './evaluate';
import { parseRuleSet } from './parse';
import { SPEC_EXAMPLE_YAML } from './spec-example.fixture';
import type { ClassifiableDefect, RuleSet } from './types';

function rs(yaml: string): RuleSet {
  const r = parseRuleSet(yaml);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.ruleSet;
}
const vm = (column: string, sourceValue: string | null, targetValue: string | null): ClassifiableDefect => ({
  type: 'VALUE_MISMATCH',
  column,
  sourceValue,
  targetValue,
});
const other = (type: string, column: string | null = null): ClassifiableDefect => ({ type, column, sourceValue: null, targetValue: null });

describe('classify: the §6.1 example', () => {
  const set = rs(SPEC_EXAMPLE_YAML);
  const c = (check: string, d: ClassifiableDefect) => classifyDefect(set, check, d);

  it('missing rows', () => {
    expect(c('transactions', other('MISSING_IN_TARGET'))).toEqual({ tier: 'EXTREME', ruleName: 'Missing transaction' });
    expect(c('tax_lines', other('MISSING_IN_SOURCE'))).toEqual({ tier: 'EXTREME', ruleName: 'Tax line missing or extra' });
    expect(c('transactions', other('MISSING_IN_SOURCE'))).toEqual({ tier: 'REVIEW', ruleName: null });
  });

  it('product code: spacing/case is Expected, a real difference Extreme', () => {
    expect(c('tx', vm('product_code', ' ulsd ', 'ULSD'))).toEqual({ tier: 'EXPECTED', ruleName: 'Product code spacing and case' });
    expect(c('tx', vm('PRODUCT_CODE', 'ULSD', 'RUL'))).toEqual({ tier: 'EXTREME', ruleName: 'Key fields must match' });
  });

  it('key fields', () => {
    expect(c('tx', vm('net_gallons', '100', '100.5'))).toEqual({ tier: 'EXTREME', ruleName: 'Key fields must match' });
  });

  it('phone numbers via the us_phone normalizer and wildcard columns', () => {
    expect(c('tx', vm('phone', '+1 (555) 010-9999', '5550109999'))).toEqual({ tier: 'EXPECTED', ruleName: 'Phone number format' });
    expect(c('tx', vm('Cell_Phone', '555.010.9999', '1-555-010-9999'))).toEqual({ tier: 'EXPECTED', ruleName: 'Phone number format' });
    expect(c('tx', vm('phone', '5550109999', '5550109998'))).toEqual({ tier: 'REVIEW', ruleName: null });
  });

  it('unit price rounded to 4 decimals', () => {
    expect(c('tx', vm('unit_price', '3.14159', '3.1416'))).toEqual({ tier: 'EXPECTED', ruleName: 'Fuel price to 4 decimals' });
    expect(c('tx', vm('unit_price', '3.1415', '3.1416'))).toEqual({ tier: 'REVIEW', ruleName: null });
  });

  it('fuel cost: large gap Extreme, within tolerance Expected, in between Review', () => {
    expect(c('tx', vm('extended_cost', '1000', '1150'))).toEqual({ tier: 'EXTREME', ruleName: 'Fuel cost large gap' });
    expect(c('tx', vm('invoice_total', '1000', '900'))).toEqual({ tier: 'EXTREME', ruleName: 'Fuel cost large gap' });
    expect(c('tx', vm('extended_cost', '10', '10.04'))).toEqual({ tier: 'EXPECTED', ruleName: 'Fuel cost within tolerance' }); // abs
    expect(c('tx', vm('extended_cost', '50000', '50040'))).toEqual({ tier: 'EXPECTED', ruleName: 'Fuel cost within tolerance' }); // 0.08 %
    expect(c('tx', vm('extended_cost', '1000', '1050'))).toEqual({ tier: 'REVIEW', ruleName: null });
  });

  it('anything else gets unmatched_tier', () => {
    expect(c('tx', vm('memo', 'a', 'b'))).toEqual({ tier: 'REVIEW', ruleName: null });
    expect(c('tx', other('DUPLICATE_KEY'))).toEqual({ tier: 'REVIEW', ruleName: null });
    expect(c('tx', other('SCHEMA_MISMATCH', 'product_code'))).toEqual({ tier: 'REVIEW', ruleName: null });
  });
});

describe('classify: evaluation rules (§6.3)', () => {
  it('no rule set → Review, no rule', () => {
    expect(classifyDefect(null, 'c', vm('x', 'a', 'b'))).toEqual({ tier: 'REVIEW', ruleName: null });
  });

  it('unmatched_tier extreme', () => {
    const set = rs('version: 1\nunmatched_tier: extreme\nrules: []\n');
    expect(classifyDefect(set, 'c', vm('x', 'a', 'b'))).toEqual({ tier: 'EXTREME', ruleName: null });
  });

  it('first applicable rule wins, in file order', () => {
    const set = rs(
      'version: 1\nrules:\n  - name: one\n    when: { columns: [x] }\n    equal_after: [lower]\n    tier: expected\n  - name: two\n    when: { columns: [x] }\n    tier: extreme\n  - name: three\n    when: {}\n    tier: expected\n',
    );
    expect(classifyDefect(set, 'c', vm('x', 'A', 'a')).ruleName).toBe('one');
    expect(classifyDefect(set, 'c', vm('x', 'A', 'b')).ruleName).toBe('two'); // condition of one fails → next
    expect(classifyDefect(set, 'c', vm('y', 'A', 'b')).ruleName).toBe('three');
  });

  it('disabled rules are skipped', () => {
    const set = rs('version: 1\nrules:\n  - name: off\n    when: {}\n    tier: extreme\n    enabled: false\n  - name: on\n    when: {}\n    tier: expected\n');
    expect(classifyDefect(set, 'c', vm('x', 'a', 'b')).ruleName).toBe('on');
  });

  it('structural differences: only rules naming the type or without columns; conditions never hold', () => {
    const set = rs(
      [
        'version: 1',
        'rules:',
        '  - name: cols',
        '    when: { columns: ["*"] }',
        '    tier: expected',
        '  - name: cond',
        '    when: {}',
        '    equal_after: [null_equals_empty]',
        '    tier: expected',
        '  - name: num',
        '    when: { defect_types: [ROW_COUNT_MISMATCH] }',
        '    numeric: { within_abs: 1000 }',
        '    tier: expected',
        '  - name: schema on phone',
        '    when: { columns: [phone], defect_types: [SCHEMA_MISMATCH] }',
        '    tier: extreme',
        '  - name: rest',
        '    when: { checks: ["*"] }',
        '    tier: review',
        '',
      ].join('\n'),
    );
    expect(classifyDefect(set, 'c', vm('anything', 'a', 'b')).ruleName).toBe('cols');
    expect(classifyDefect(set, 'c', other('MISSING_IN_TARGET')).ruleName).toBe('rest');
    expect(classifyDefect(set, 'c', { type: 'ROW_COUNT_MISMATCH', column: null, sourceValue: '10', targetValue: '11' }).ruleName).toBe('rest');
    expect(classifyDefect(set, 'c', other('SCHEMA_MISMATCH', 'PHONE'))).toEqual({ tier: 'EXTREME', ruleName: 'schema on phone' });
    expect(classifyDefect(set, 'c', other('SCHEMA_MISMATCH', 'email')).ruleName).toBe('rest');
  });

  it('null handling: equal_after false with one null; null_equals_empty makes NULL = ""', () => {
    const set = rs(
      'version: 1\nrules:\n  - name: blank\n    when: { columns: [memo] }\n    equal_after: [null_equals_empty, trim]\n    tier: expected\n  - name: trimmed\n    when: { columns: [name] }\n    equal_after: [trim]\n    tier: expected\n',
    );
    expect(classifyDefect(set, 'c', vm('memo', null, '  ')).ruleName).toBe('blank');
    expect(classifyDefect(set, 'c', vm('name', null, '')).ruleName).toBeNull();
  });

  it('source_matches / target_matches scope', () => {
    const set = rs('version: 1\nrules:\n  - name: placeholder\n    when: { target_matches: "^N/A$" }\n    tier: expected\n');
    expect(classifyDefect(set, 'c', vm('x', null, 'N/A')).ruleName).toBe('placeholder');
    expect(classifyDefect(set, 'c', vm('x', 'N/A', 'n/a')).ruleName).toBeNull();
  });

  it('date_only on compare-normalized timestamps', () => {
    const set = rs('version: 1\nrules:\n  - name: day\n    when: { columns: ["*_date"] }\n    equal_after: [date_only]\n    tier: expected\n');
    expect(classifyDefect(set, 'c', vm('delivery_date', '2026-12-14T00:00:00.000Z', '2026-12-14T07:30:00.000Z')).ruleName).toBe('day');
    expect(classifyDefect(set, 'c', vm('delivery_date', '2026-12-14T00:00:00.000Z', '2026-12-15T00:00:00.000Z')).ruleName).toBeNull();
  });

  it('classify keeps the defect fields and adds tier + ruleName', () => {
    const set = rs('version: 1\nrules:\n  - name: all\n    when: {}\n    tier: expected\n');
    const out = classify(set, 'c', [{ ...vm('x', 'a', 'b'), id: 7 }]);
    expect(out).toEqual([{ type: 'VALUE_MISMATCH', column: 'x', sourceValue: 'a', targetValue: 'b', id: 7, tier: 'EXPECTED', ruleName: 'all' }]);
  });
});
