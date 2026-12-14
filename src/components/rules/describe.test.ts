import { describe, expect, it } from 'vitest';
import type { Rule } from '@/lib/rules/types';
import { conditionText, lineRange, scopeParts, transformText } from './describe';

const rule = (r: Partial<Rule>): Rule => ({ name: 'r', when: {}, tier: 'REVIEW', enabled: true, ...r });

describe('rule preview text', () => {
  it('describes transforms', () => {
    expect(transformText({ op: 'trim' })).toBe('trim');
    expect(transformText({ op: 'strip_leading', arg: '1' })).toBe('strip_leading "1"');
    expect(transformText({ op: 'round', arg: 4 })).toBe('round 4');
    expect(transformText({ op: 'replace', pattern: '-+', with: '' })).toBe('replace /-+/ with ""');
  });

  it('describes conditions', () => {
    expect(conditionText(rule({}))).toBe('Always');
    expect(conditionText(rule({ equalAfter: [{ op: 'digits_only' }, { op: 'strip_leading', arg: '1' }] }))).toBe('Equal after digits_only → strip_leading "1"');
    expect(conditionText(rule({ numeric: { within_abs: '0.05', within_pct: '0.1', combine: 'or' } }))).toBe('Within ±0.05 or within 0.1%');
    expect(conditionText(rule({ numeric: { abs_diff_gte: '100', combine: 'and' } }))).toBe('Difference ≥ 100');
  });

  it('lists only the scope keys given', () => {
    expect(scopeParts(rule({}))).toEqual([]);
    expect(scopeParts(rule({ when: { columns: ['phone', '*_phone'], defect_types: ['VALUE_MISMATCH'] } }))).toEqual([
      { label: 'Columns', value: 'phone, *_phone' },
      { label: 'Types', value: 'VALUE_MISMATCH' },
    ]);
  });

  it('finds line offsets', () => {
    const text = 'a\nbb\nccc';
    expect(lineRange(text, 1)).toEqual([0, 1]);
    expect(lineRange(text, 2)).toEqual([2, 4]);
    expect(lineRange(text, 3)).toEqual([5, 8]);
    expect(lineRange(text, 9)).toEqual([8, 8]);
  });
});
