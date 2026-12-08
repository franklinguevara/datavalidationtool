import { describe, expect, it } from 'vitest';
import { charDiff, numericDelta } from './diff-display';

describe('numericDelta', () => {
  it('shows the signed difference with the inputs’ scale and the percentage of the source', () => {
    expect(numericDelta('125.00', '125.50')).toEqual({ delta: '+0.50', percent: '+0.4%' });
    expect(numericDelta('250', '255')).toEqual({ delta: '+5', percent: '+2.0%' });
    expect(numericDelta('10', '9')).toEqual({ delta: '-1', percent: '-10.0%' });
  });
  it('compares as decimals, never floats', () => {
    expect(numericDelta('0.1', '0.3')).toEqual({ delta: '+0.2', percent: '+200.0%' });
    expect(numericDelta('12345678901234567890.01', '12345678901234567890.02')).toEqual({ delta: '+0.01', percent: '+0.0%' });
  });
  it('omits the percentage when the source is zero', () => {
    expect(numericDelta('0', '3.5')).toEqual({ delta: '+3.5', percent: null });
  });
  it('adds thousands separators to large deltas', () => {
    expect(numericDelta('1000', '1251000')).toEqual({ delta: '+1,250,000', percent: '+125000.0%' });
  });
  it('returns null for anything that is not two numbers', () => {
    expect(numericDelta('abc', '1')).toBeNull();
    expect(numericDelta(null, '1')).toBeNull();
    expect(numericDelta('', '1')).toBeNull();
    expect(numericDelta('2026-01-01', '2026-01-02')).toBeNull();
    expect(numericDelta('1', '1')).toBeNull();
  });
});

describe('charDiff', () => {
  it('splits strings into common prefix, differing middles and common suffix', () => {
    expect(charDiff('carla@example.com', 'carla.diaz@example.com')).toEqual({ prefix: 'carla', source: '', target: '.diaz', suffix: '@example.com' });
    expect(charDiff('phone', 'phone_number')).toEqual({ prefix: 'phone', source: '', target: '_number', suffix: '' });
    expect(charDiff('abc', 'xyz')).toEqual({ prefix: '', source: 'abc', target: 'xyz', suffix: '' });
  });
  it('does not let prefix and suffix overlap', () => {
    expect(charDiff('aa', 'aaa')).toEqual({ prefix: 'aa', source: '', target: 'a', suffix: '' });
  });
  it('keeps surrogate pairs whole', () => {
    const r = charDiff('a😀b', 'a😁b');
    expect(r.prefix + r.source + r.suffix).toBe('a😀b');
    expect(r.prefix + r.target + r.suffix).toBe('a😁b');
    expect(r.source).toBe('😀');
  });
});
