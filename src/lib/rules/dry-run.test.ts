import { describe, expect, it } from 'vitest';
import { parseRuleSet } from './parse';
import { reclassifiedRawCounts, reclassify, type StoredDifference } from './dry-run';

const rules = (yaml: string) => {
  const r = parseRuleSet(yaml);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.ruleSet;
};

const d = (id: string, checkName: string, column: string, s: string, t: string, tier: StoredDifference['tier'] = 'REVIEW', ruleName: string | null = null): StoredDifference => ({
  id, checkName, type: 'VALUE_MISMATCH', key: { id }, column, sourceValue: s, targetValue: t, tier, ruleName,
});

const stored = [d('1', 'orders', 'amount', '10.00', '10.01'), d('2', 'orders', 'amount', '10', '99'), d('3', 'customers', 'email', 'A@x.com', 'a@x.com')];

describe('reclassify (§6.7)', () => {
  it('reports counts before → after per check and every difference that changes, with the rule that now applies', () => {
    const rs = rules(`version: 1
name: v2
rules:
  - name: Pennies
    when: { columns: [amount] }
    numeric: { within_abs: 0.05 }
    tier: expected
  - name: Big amounts
    when: { columns: [amount] }
    numeric: { abs_diff_gte: 50 }
    tier: extreme
  - name: Email case
    when: { columns: [email] }
    equal_after: [lower]
    tier: expected
`);
    const r = reclassify(rs, stored);
    expect(r.before).toEqual({ expected: 0, review: 3, extreme: 0 });
    expect(r.after).toEqual({ expected: 2, review: 0, extreme: 1 });
    expect(r.byCheck.orders).toEqual({ before: { expected: 0, review: 2, extreme: 0 }, after: { expected: 1, review: 0, extreme: 1 } });
    expect(r.changed).toBe(3);
    expect(r.changes.map((c) => [c.id, c.to.tier, c.to.ruleName])).toEqual([
      ['1', 'EXPECTED', 'Pennies'],
      ['2', 'EXTREME', 'Big amounts'],
      ['3', 'EXPECTED', 'Email case'],
    ]);
  });

  it('no rule set puts everything back to Review; unchanged differences are not listed', () => {
    const r = reclassify(null, [d('1', 'orders', 'amount', '1', '2', 'EXPECTED', 'Pennies'), d('2', 'orders', 'amount', '1', '2')]);
    expect(r.changes.map((c) => c.id)).toEqual(['1']);
    expect(r.after).toEqual({ expected: 0, review: 2, extreme: 0 });
  });

  it('moves only the stored differences when a check was capped', () => {
    expect(reclassifiedRawCounts({ expected: 0, review: 100, extreme: 0 }, { before: { expected: 0, review: 10, extreme: 0 }, after: { expected: 4, review: 6, extreme: 0 } })).toEqual({
      expected: 4,
      review: 96,
      extreme: 0,
    });
  });
});
