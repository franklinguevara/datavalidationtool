import { describe, expect, it } from 'vitest';
import { cleanStep, describePattern, detectPatterns, numericDifference, patternRule, primaryPattern } from './patterns';
import { equalAfter } from './transforms';

const vm = (s: string | null, t: string | null) => detectPatterns({ type: 'VALUE_MISMATCH', column: 'c', sourceValue: s, targetValue: t });

describe('detectPatterns (§9.2)', () => {
  it('structural defects give struct:<TYPE>', () => {
    expect(detectPatterns({ type: 'MISSING_IN_TARGET', column: null, sourceValue: null, targetValue: null })).toEqual(['struct:MISSING_IN_TARGET']);
    expect(detectPatterns({ type: 'duplicate_key', column: null, sourceValue: null, targetValue: null })).toEqual(['struct:DUPLICATE_KEY']);
  });

  it('single transforms in the fixed order, most specific first', () => {
    expect(vm('ACME ', 'ACME')[0]).toBe('eq:trim');
    expect(vm('a  b', 'a b')[0]).toBe('eq:collapse_spaces');
    expect(vm('Acme', 'ACME')).toEqual(['eq:lower', 'eq:trim+upper']);
    expect(vm('007', '7')[0]).toBe('eq:strip_leading_zeros');
    expect(vm('(305) 555-1234', '305.555.1234')[0]).toBe('eq:digits_only');
    expect(vm('A-B', 'AB')[0]).toBe('eq:alnum_only');
    expect(vm('2026-12-01 10:00:00', '2026-12-01')[0]).toBe('eq:date_only');
    expect(vm(null, '')).toEqual(['eq:null_equals_empty']);
  });

  it('lists every explanation, not only the first', () => {
    expect(vm('ACME ', 'acme')).toEqual(['eq:trim+upper']);
    expect(vm(' 007', '7')).toEqual(['eq:trim+strip_leading_zeros']);
  });

  it('digits_only / alnum_only reducing both sides to nothing explain nothing', () => {
    expect(vm('abc', 'def')).toEqual(['unexplained']);
    expect(vm('---', '...')).toEqual(['unexplained']);
  });

  it('pairs: phone numbers with a country code', () => {
    expect(vm('1-305-555-1234', '3055551234')).toContain('eq:digits_only+strip_leading:1');
    expect(vm('+13055551234', '3055551234')).toContain('eq:strip_leading:+1+digits_only');
  });

  it('rounding: the most decimal places that still equalise', () => {
    expect(vm('10.004', '10.001')).toContain('eq:round:2');
    expect(vm('10.004', '10.001')).not.toContain('eq:round:3');
    expect(vm('10.5', '11.4')).toContain('eq:round:0');
    expect(vm('1.0000001', '1.0000009')).toContain('eq:round:5');
  });

  it('time shift: whole hours, −14…14', () => {
    expect(vm('2026-12-01 10:00:00', '2026-12-01 15:00:00')).toEqual(['eq:date_only', 'eq:time_shift:5']);
    expect(vm('2026-12-01T22:00:00Z', '2026-12-02T03:00:00Z')).toEqual(['eq:time_shift:5']);
    expect(vm('2026-12-01T10:00:00Z', '2026-12-01T04:00:00Z')).toContain('eq:time_shift:-6');
    expect(vm('2026-12-01 23:00:00', '2026-12-02 00:30:00')).toEqual(['unexplained']);
    expect(vm('2026-12-01 10:00:00', '2026-12-02 10:00:00')).toEqual(['unexplained']);
  });

  it('numeric differences: absolute and percent buckets', () => {
    expect(vm('100.00', '100.03')).toEqual(['eq:round:1', 'num:abs:0.05', 'num:pct:0.05']);
    expect(vm('100', '250')).toEqual(['num:abs:gt100', 'num:pct:gt100']);
    expect(vm('0', '0.5')).toEqual(['num:abs:0.5']);
  });

  it('nothing found → unexplained', () => {
    expect(vm('Miami', 'Tampa')).toEqual(['unexplained']);
    expect(vm('x', null)).toEqual(['unexplained']);
  });

  it('every equal_after pattern really equalises the values', () => {
    const cases: [string | null, string | null][] = [
      ['ACME ', 'acme'],
      ['1-305-555-1234', '3055551234'],
      ['+13055551234', '3055551234'],
      [' 007', '7'],
      ['10.004', '10.001'],
    ];
    for (const [s, t] of cases) {
      for (const p of vm(s, t)) {
        const r = patternRule(p);
        if (r?.kind === 'equal_after') expect(equalAfter(s, t, r.chain), `${p} on ${s} / ${t}`).toBe(true);
      }
    }
  });
});

describe('pattern helpers', () => {
  it('primaryPattern', () => {
    expect(primaryPattern(['eq:trim', 'eq:lower'])).toBe('eq:trim');
    expect(primaryPattern([])).toBe('unexplained');
  });

  it('patternRule', () => {
    expect(patternRule('eq:round:2')).toEqual({ kind: 'equal_after', chain: [{ op: 'round', arg: 2 }] });
    expect(patternRule('num:pct:0.5')).toEqual({ kind: 'numeric', measure: 'pct' });
    expect(patternRule('struct:MISSING_IN_SOURCE')).toEqual({ kind: 'defect_type', defectType: 'MISSING_IN_SOURCE' });
    expect(patternRule('eq:time_shift:5')).toEqual({ kind: 'equal_after', chain: [{ op: 'time_shift_hours', arg: 5 }] });
    expect(patternRule('unexplained')).toBeNull();
  });

  it('cleanStep rounds up to 0.01, 0.05, 0.1, 0.5, 1, 5, 10…', () => {
    expect(cleanStep('0.003')).toBe('0.01');
    expect(cleanStep('0.01')).toBe('0.01');
    expect(cleanStep('0.011')).toBe('0.05');
    expect(cleanStep('0.07')).toBe('0.1');
    expect(cleanStep('0.3')).toBe('0.5');
    expect(cleanStep('3')).toBe('5');
    expect(cleanStep('7')).toBe('10');
    expect(cleanStep('42')).toBe('50');
    expect(cleanStep('0')).toBe('0.01');
  });

  it('numericDifference', () => {
    expect(numericDifference('abs', '100', '100.25')).toBe('0.25');
    expect(numericDifference('pct', '200', '201')).toBe('0.5');
    expect(numericDifference('pct', '0', '1')).toBeNull();
    expect(numericDifference('abs', 'x', '1')).toBeNull();
  });

  it('describePattern', () => {
    expect(describePattern('eq:digits_only+strip_leading:1')).toBe('Equal after digits_only then strip_leading "1"');
    expect(describePattern('eq:round:1')).toBe('Equal after rounding to 1 decimal place');
    expect(describePattern('num:abs:0.05')).toBe('Numbers differ by at most 0.05');
    expect(describePattern('num:pct:gt100')).toBe('Numbers differ by more than 100%');
    expect(describePattern('eq:time_shift:-1')).toBe('Timestamps 1 hour apart');
    expect(describePattern('struct:MISSING_IN_TARGET')).toBe('Structural: missing in target');
    expect(describePattern('unexplained')).toBe('No pattern found');
  });
});
