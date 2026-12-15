import { describe, expect, it } from 'vitest';
import { ruleSetContextWarnings } from './context';
import { parseRuleSet } from './parse';

const yaml = `version: 1
name: t
rules:
  - name: Balances
    when: { checks: [balances_*], columns: [Balance] }
    tier: expected
  - name: Ghost check
    when: { checks: [no_such_check] }
    tier: review
  - name: Ghost column
    when: { columns: [nope_*] }
    tier: extreme
`;

describe('ruleSetContextWarnings (§6.6)', () => {
  const parsed = parseRuleSet(yaml);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  it('flags checks and columns no monitor of the rule set has (wildcards; columns case-insensitive)', () => {
    const w = ruleSetContextWarnings(parsed.ruleSet, { checks: ['balances_daily', 'orders'], columns: ['id', 'balance'] });
    expect(w.map((x) => [x.ruleName, x.message.includes('check') ? 'check' : 'column'])).toEqual([
      ['Ghost check', 'check'],
      ['Ghost column', 'column'],
    ]);
    expect(w[0]).toMatchObject({ severity: 'warning', line: 7 });
  });
  it('says nothing without monitors, and nothing about columns while they are unknown', () => {
    expect(ruleSetContextWarnings(parsed.ruleSet, { checks: [], columns: ['x'] })).toEqual([]);
    expect(ruleSetContextWarnings(parsed.ruleSet, { checks: ['balances_daily'], columns: null }).map((x) => x.ruleName)).toEqual(['Ghost check']);
  });
});
