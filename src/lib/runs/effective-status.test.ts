import { describe, expect, it } from 'vitest';
import { canonicalJson, matchingRule, ruleMatches, type RuleLike } from './effective-status';

describe('acceptance rules', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  const base: RuleLike = {
    id: 'r1',
    checkName: 'orders',
    defectType: 'VALUE_MISMATCH',
    key: null,
    column: null,
    enabled: true,
    expiresAt: null,
  };
  const defect = { type: 'VALUE_MISMATCH', key: { id: 7, region: 'EU' }, column: 'amount' };

  it('matches on check name and defect type; key and column are optional narrowers', () => {
    expect(ruleMatches(base, 'orders', defect, now)).toBe(true);
    expect(ruleMatches(base, 'customers', defect, now)).toBe(false);
    expect(ruleMatches({ ...base, defectType: 'MISSING_IN_TARGET' }, 'orders', defect, now)).toBe(false);
    expect(ruleMatches({ ...base, column: 'amount' }, 'orders', defect, now)).toBe(true);
    expect(ruleMatches({ ...base, column: 'status' }, 'orders', defect, now)).toBe(false);
    expect(ruleMatches({ ...base, key: { region: 'EU', id: 7 } }, 'orders', defect, now)).toBe(true);
    expect(ruleMatches({ ...base, key: { region: 'EU', id: 8 } }, 'orders', defect, now)).toBe(false);
  });

  it('ignores disabled and expired rules', () => {
    expect(ruleMatches({ ...base, enabled: false }, 'orders', defect, now)).toBe(false);
    expect(ruleMatches({ ...base, expiresAt: new Date('2026-12-08T11:59:59Z') }, 'orders', defect, now)).toBe(false);
    expect(ruleMatches({ ...base, expiresAt: now }, 'orders', defect, now)).toBe(false);
    expect(ruleMatches({ ...base, expiresAt: new Date('2026-12-09T00:00:00Z') }, 'orders', defect, now)).toBe(true);
  });

  it('returns the first matching rule', () => {
    const rules = [{ ...base, id: 'a', enabled: false }, { ...base, id: 'b' }, { ...base, id: 'c' }];
    expect(matchingRule(rules, 'orders', defect, now)?.id).toBe('b');
    expect(matchingRule(rules, 'other', defect, now)).toBeNull();
  });

  it('compares keys independent of property order, but not of value types', () => {
    expect(canonicalJson({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe('{"a":[1,{"c":3,"d":2}],"b":1}');
    expect(canonicalJson({ id: '7' })).not.toBe(canonicalJson({ id: 7 }));
  });
});
