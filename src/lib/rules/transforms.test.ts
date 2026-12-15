import { describe, expect, it } from 'vitest';
import { applyTransform, applyTransforms, equalAfter, replacePatternProblem } from './transforms';
import type { Transform } from './types';

const t = (op: string, arg?: string | number) => (arg === undefined ? { op } : { op, arg }) as Transform;

describe('transforms (§6.5)', () => {
  it.each<[Transform, string, string]>([
    [t('trim'), '  a b \t', 'a b'],
    [t('collapse_spaces'), 'a   b\t\nc', 'a b c'],
    [t('lower'), 'AbC', 'abc'],
    [t('upper'), 'aBc', 'ABC'],
    [t('digits_only'), '+1 (555) 010-9999', '15550109999'],
    [t('alnum_only'), 'AB-12 ü/3', 'AB12ü3'],
    [t('strip_leading', '1'), '15550109999', '5550109999'],
    [t('strip_leading', '1'), '115', '15'], // one occurrence only
    [t('strip_leading', '1'), '5551', '5551'],
    [t('strip_trailing', '.0'), '12.0', '12'],
    [t('strip_trailing', 'x'), 'xax', 'xa'],
    [t('remove_chars', '-() '), '(555) 010-9999', '5550109999'],
    [t('strip_leading_zeros'), '000123', '123'],
    [t('strip_leading_zeros'), '000', '0'],
    [t('strip_leading_zeros'), '00.5', '0.5'],
    [t('strip_leading_zeros'), 'A007', 'A007'],
    [t('round', 4), '3.14159', '3.1416'],
    [t('round', 2), '2.345', '2.35'],
    [t('round', 2), '-2.345', '-2.35'], // half away from zero
    [t('round', 0), '2.5', '3'],
    [t('round', 2), '1.2', '1.2'],
    [t('round', 2), '-0.001', '0'],
    [t('round', 2), 'abc', 'abc'], // non-numeric unchanged
    [t('round', 20), '0.123456789012345678901234', '0.1234567890123456789'],
    [t('truncate', 2), '2.349', '2.34'],
    [t('truncate', 2), '-2.349', '-2.34'],
    [t('truncate', 0), '9.99', '9'],
    [t('date_only'), '2026-12-14T23:59:59.000Z', '2026-12-14'],
    [t('date_only'), '2026-12-14 08:00:00', '2026-12-14'],
    [t('date_only'), '2026-12-14', '2026-12-14'],
    [t('date_only'), 'not a date', 'not a date'],
    [t('null_equals_empty'), 'x', 'x'],
  ])('%o: %s → %s', (tr, input, out) => {
    expect(applyTransform(input, tr)).toBe(out);
  });

  it('keeps null as null, except null_equals_empty', () => {
    for (const op of ['trim', 'lower', 'digits_only', 'date_only', 'strip_leading_zeros']) expect(applyTransform(null, t(op))).toBeNull();
    expect(applyTransform(null, t('round', 2))).toBeNull();
    expect(applyTransform(null, t('null_equals_empty'))).toBe('');
  });

  it('replace: regex, global, literal replacement text', () => {
    const r = (pattern: string, w: string) => ({ op: 'replace', pattern, with: w }) as Transform;
    expect(applyTransform('INV-0012-A', r('-', ''))).toBe('INV0012A');
    expect(applyTransform('ACME Corp.', r('\\s*(Corp|Inc)\\.?$', ''))).toBe('ACME');
    expect(applyTransform('a1b2', r('(\\d)', '$1$1'))).toBe('a$1$1b$1$1'); // $1 is not expanded
    expect(applyTransform(null, r('x', 'y'))).toBeNull();
    // the cached global regex has no lastIndex leakage between calls
    expect(applyTransform('xx', r('x', 'y'))).toBe('yy');
    expect(applyTransform('xx', r('x', 'y'))).toBe('yy');
  });

  it('replacePatternProblem', () => {
    expect(replacePatternProblem('^[A-Z]+-')).toBeNull();
    expect(replacePatternProblem('(?<name>a)')).toBeNull();
    expect(replacePatternProblem('a(?!b)')).toMatch(/lookaround/);
    expect(replacePatternProblem('(?<=a)b')).toMatch(/lookaround/);
    expect(replacePatternProblem('(a)\\1')).toMatch(/backreference/);
    expect(replacePatternProblem('(?<n>a)\\k<n>')).toMatch(/backreference/);
    expect(replacePatternProblem('(')).toMatch(/not a valid/);
    expect(replacePatternProblem('')).toMatch(/empty/);
  });

  it('applies chains in order', () => {
    expect(applyTransforms(' +1-555-010-9999 ', [t('digits_only'), t('strip_leading', '1')])).toBe('5550109999');
    // order matters: strip_leading before digits_only sees the "+"
    expect(applyTransforms('+15550109999', [t('strip_leading', '1'), t('digits_only')])).toBe('15550109999');
  });

  it('equal_after compares the transformed values', () => {
    expect(equalAfter(' ab-1 ', 'AB-1', [t('trim'), t('upper')])).toBe(true);
    expect(equalAfter('ab-1', 'AB-2', [t('trim'), t('upper')])).toBe(false);
    expect(equalAfter('3.14159', '3.1416', [t('round', 4)])).toBe(true);
  });

  it('equal_after: one side null is never equal unless null_equals_empty', () => {
    expect(equalAfter(null, '', [t('trim')])).toBe(false);
    expect(equalAfter(null, '  ', [t('trim')])).toBe(false);
    expect(equalAfter(null, '', [t('null_equals_empty')])).toBe(true);
    expect(equalAfter(null, '  ', [t('null_equals_empty'), t('trim')])).toBe(true);
    expect(equalAfter(null, 'x', [t('null_equals_empty')])).toBe(false);
  });

  it('time_shift_hours: equal when the target is exactly n hours after the source (§6.5)', () => {
    const shift = (n: number) => t('time_shift_hours', n);
    expect(equalAfter('2026-12-01 10:00:00', '2026-12-01 15:00:00', [shift(5)])).toBe(true);
    expect(equalAfter('2026-12-01T22:00:00Z', '2026-12-02T03:00:00Z', [shift(5)])).toBe(true);
    expect(equalAfter('2026-12-01T10:00:00Z', '2026-12-01T04:00:00Z', [shift(-6)])).toBe(true);
    // Direction and size matter.
    expect(equalAfter('2026-12-01 15:00:00', '2026-12-01 10:00:00', [shift(5)])).toBe(false);
    expect(equalAfter('2026-12-01 10:00:00', '2026-12-01 15:00:01', [shift(5)])).toBe(false);
    // Offsets are honoured: the same instant written in two zones is a shift of 0, not 5.
    expect(equalAfter('2026-12-01T10:00:00Z', '2026-12-01T05:00:00-05:00', [shift(5)])).toBe(false);
    // Earlier steps apply to both sides first.
    expect(equalAfter(' 2026-12-01 10:00:00 ', '2026-12-01 12:00:00', [t('trim'), shift(2)])).toBe(true);
    // Not timestamps, or null: never equal.
    expect(equalAfter('abc', 'abc', [shift(1)])).toBe(false);
    expect(equalAfter(null, '2026-12-01 10:00:00', [shift(1)])).toBe(false);
    // On a single value it changes nothing (it compares two values).
    expect(applyTransform('2026-12-01 10:00:00', shift(3))).toBe('2026-12-01 10:00:00');
  });

  it('map: translates the source value through a named table, then compares (FH §3)', () => {
    const maps = { ascend_to_ve: new Map([['DRV-7', 'D0007'], ['T-1', 'TRK1']]) };
    const map = t('map', 'ascend_to_ve');
    expect(equalAfter('DRV-7', 'D0007', [map], { maps })).toBe(true);
    expect(equalAfter('DRV-7', 'D0008', [map], { maps })).toBe(false);
    // Steps before apply to both sides; steps after apply to the translated value and the target.
    expect(equalAfter(' drv-7 ', 'd0007', [t('trim'), t('upper'), map, t('lower')], { maps })).toBe(true);
    // No translation (or no table this run): the source stays as is, so different values stay different.
    expect(equalAfter('X', 'Y', [map], { maps })).toBe(false);
    expect(equalAfter('DRV-7', 'D0007', [map])).toBe(false);
    expect(equalAfter('same', 'same', [map])).toBe(true);
    expect(equalAfter(null, null, [map], { maps })).toBe(true);
    // On a single value it changes nothing.
    expect(applyTransform('DRV-7', map)).toBe('DRV-7');
  });
});
