import { describe, expect, it } from 'vitest';
import { numericHolds } from './numeric';
import type { NumericCondition } from './types';

const c = (x: Omit<NumericCondition, 'combine'> & { combine?: 'and' | 'or' }): NumericCondition => ({ combine: 'and', ...x });

describe('numeric conditions (§6.4)', () => {
  it('within_abs is inclusive', () => {
    const n = c({ within_abs: '0.05' });
    expect(numericHolds(n, '100.00', '100.05')).toBe(true);
    expect(numericHolds(n, '100.05', '100')).toBe(true);
    expect(numericHolds(n, '100', '100.051')).toBe(false);
    expect(numericHolds(n, '-1.02', '-1.06')).toBe(true);
    expect(numericHolds(n, '-0.02', '0.02')).toBe(true);
  });

  it('within_abs uses decimals, not floats', () => {
    // 0.1 + 0.2 vs 0.3 style: exactly 0.3 apart with threshold 0.3 holds
    expect(numericHolds(c({ within_abs: '0.3' }), '0.1', '0.4')).toBe(true);
    expect(numericHolds(c({ within_abs: '0' }), '12345678901234567890.000000001', '12345678901234567890.000000002')).toBe(false);
    expect(numericHolds(c({ within_abs: '0.000000001' }), '12345678901234567890.000000001', '12345678901234567890.000000002')).toBe(true);
  });

  it('within_pct is relative to |source|', () => {
    const n = c({ within_pct: '0.1' }); // 0.1 %
    expect(numericHolds(n, '1000', '1001')).toBe(true);
    expect(numericHolds(n, '1000', '1001.01')).toBe(false);
    expect(numericHolds(n, '-1000', '-999')).toBe(true); // |s| for negatives
    expect(numericHolds(n, '-1000', '-998.9')).toBe(false);
  });

  it('within_pct with source 0 holds only when target is 0', () => {
    expect(numericHolds(c({ within_pct: '50' }), '0', '0')).toBe(true);
    expect(numericHolds(c({ within_pct: '50' }), '0', '0.0001')).toBe(false);
  });

  it('abs_diff_gte', () => {
    const n = c({ abs_diff_gte: '100' });
    expect(numericHolds(n, '0', '100')).toBe(true);
    expect(numericHolds(n, '-50', '50')).toBe(true);
    expect(numericHolds(n, '1', '100.99')).toBe(false);
  });

  it('pct_diff_gte, incl. source 0', () => {
    const n = c({ pct_diff_gte: '10' });
    expect(numericHolds(n, '100', '110')).toBe(true);
    expect(numericHolds(n, '-100', '-89')).toBe(true);
    expect(numericHolds(n, '100', '109.99')).toBe(false);
    expect(numericHolds(n, '0', '1')).toBe(true);
    expect(numericHolds(n, '0', '0')).toBe(false);
  });

  it('two within_* combine with AND by default', () => {
    const n = c({ within_abs: '0.05', within_pct: '0.1' });
    expect(numericHolds(n, '10', '10.04')).toBe(false); // abs ok, pct (0.01) not
    expect(numericHolds(n, '1000', '1000.04')).toBe(true);
    expect(numericHolds(n, '1000', '1000.5')).toBe(false); // pct ok, abs not
  });

  it('or_within_* combine with OR', () => {
    const n = c({ within_abs: '0.05', within_pct: '0.1', combine: 'or' });
    expect(numericHolds(n, '10', '10.04')).toBe(true); // abs
    expect(numericHolds(n, '1000', '1000.5')).toBe(true); // pct
    expect(numericHolds(n, '1000', '1002')).toBe(false); // neither
  });

  it('non-numeric or null values make the condition false', () => {
    const n = c({ within_abs: '1000' });
    expect(numericHolds(n, 'abc', '1')).toBe(false);
    expect(numericHolds(n, '1', null)).toBe(false);
    expect(numericHolds(n, null, null)).toBe(false);
    expect(numericHolds(c({ abs_diff_gte: '0' }), '2026-01-01', '1')).toBe(false);
  });

  it('accepts canonical decimal strings incl. exponent and surrounding spaces', () => {
    expect(numericHolds(c({ within_abs: '0.5' }), ' 1e2 ', '100.4')).toBe(true);
  });

  it('a condition with no tests never holds', () => {
    expect(numericHolds(c({}), '1', '1')).toBe(false);
  });
});
