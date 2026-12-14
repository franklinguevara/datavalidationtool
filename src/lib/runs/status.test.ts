import { describe, expect, it } from 'vitest';
import { checkCounters, checkStatusFromTiers, runStatusFromChecks } from './status';

const c = (expected: number, review: number, extreme: number) => ({ expected, review, extreme });

describe('checkStatusFromTiers (MR §5)', () => {
  it('is the worst tier, PASS when only Match, ERROR when the check could not run', () => {
    expect(checkStatusFromTiers(c(0, 0, 0))).toBe('PASS');
    expect(checkStatusFromTiers(c(4, 0, 0))).toBe('EXPECTED');
    expect(checkStatusFromTiers(c(4, 1, 0))).toBe('REVIEW');
    expect(checkStatusFromTiers(c(4, 1, 1))).toBe('EXTREME');
    expect(checkStatusFromTiers(c(0, 0, 1))).toBe('EXTREME');
    expect(checkStatusFromTiers(null)).toBe('ERROR');
  });
});

describe('runStatusFromChecks (A3)', () => {
  it('follows the worst check', () => {
    expect(runStatusFromChecks(['PASS', 'PASS'])).toBe('PASSED');
    expect(runStatusFromChecks(['PASS', 'EXPECTED'])).toBe('PASSED_WITH_EXCEPTIONS');
    expect(runStatusFromChecks(['EXPECTED', 'REVIEW', 'PASS'])).toBe('NEEDS_REVIEW');
    expect(runStatusFromChecks(['REVIEW', 'EXTREME'])).toBe('FAILED');
  });
  it('is ERROR when any check errored or there were no checks (SPEC §8.1)', () => {
    expect(runStatusFromChecks(['EXTREME', 'ERROR'])).toBe('ERROR');
    expect(runStatusFromChecks([])).toBe('ERROR');
  });
});

describe('checkCounters', () => {
  it('counts Expected as passed and Review/Extreme as failed', () => {
    expect(checkCounters(['PASS', 'EXPECTED', 'REVIEW', 'EXTREME', 'ERROR'])).toEqual({ passed: 2, failed: 2, errored: 1 });
  });
});
