import { describe, expect, it } from 'vitest';
import { canonicalJson, effectiveCheckStatus, effectiveRunStatus, matchingRule, ruleMatches, type RuleLike } from './effective-status';

describe('effectiveCheckStatus', () => {
  const fail = { rawStatus: 'FAIL' as const, defectCount: 3, defectsStored: 3 };
  it('keeps PASS and ERROR', () => {
    expect(effectiveCheckStatus({ rawStatus: 'PASS', defectCount: 0, defectsStored: 0, defectsAccepted: 0 })).toBe('PASS');
    expect(effectiveCheckStatus({ rawStatus: 'ERROR', defectCount: 0, defectsStored: 0, defectsAccepted: 0 })).toBe('ERROR');
  });
  it('is ACCEPTED only when every stored defect is accepted', () => {
    expect(effectiveCheckStatus({ ...fail, defectsAccepted: 3 })).toBe('ACCEPTED');
    expect(effectiveCheckStatus({ ...fail, defectsAccepted: 2 })).toBe('FAIL');
    expect(effectiveCheckStatus({ ...fail, defectsAccepted: 0 })).toBe('FAIL');
  });
  it('stays FAIL when defects were capped, even if all stored ones are accepted', () => {
    expect(effectiveCheckStatus({ rawStatus: 'FAIL', defectCount: 5000, defectsStored: 1000, defectsAccepted: 1000 })).toBe('FAIL');
  });
  it('stays FAIL for a failing check without stored defects', () => {
    expect(effectiveCheckStatus({ rawStatus: 'FAIL', defectCount: 0, defectsStored: 0, defectsAccepted: 0 })).toBe('FAIL');
  });
});

describe('effectiveRunStatus', () => {
  it('is PASSED_WITH_EXCEPTIONS when every check passes or is accepted, at least one accepted', () => {
    expect(effectiveRunStatus('FAILED', ['PASS', 'ACCEPTED'])).toBe('PASSED_WITH_EXCEPTIONS');
    expect(effectiveRunStatus('FAILED', ['ACCEPTED'])).toBe('PASSED_WITH_EXCEPTIONS');
  });
  it('stays FAILED with any open failure', () => {
    expect(effectiveRunStatus('FAILED', ['ACCEPTED', 'FAIL'])).toBe('FAILED');
    expect(effectiveRunStatus('FAILED', [])).toBe('FAILED');
  });
  it('never changes other raw statuses', () => {
    for (const s of ['PASSED', 'ERROR', 'RUNNING', 'SKIPPED'] as const) expect(effectiveRunStatus(s, ['ACCEPTED'])).toBe(s);
  });
});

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
