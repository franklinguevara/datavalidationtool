import { describe, expect, it } from 'vitest';
import { normalizeValue, valuesEqual } from './normalize';

const n = (v: unknown, o: { trim?: boolean; caseInsensitive?: boolean } = {}) =>
  normalizeValue(v, { trim: false, caseInsensitive: false, ...o });

describe('normalizeValue', () => {
  it('maps null/undefined to the NULL sentinel', () => {
    expect(n(null)).toEqual({ kind: 'null', text: null, cmp: '\u0000NULL' });
    expect(n(undefined).kind).toBe('null');
  });

  it('canonicalizes numbers and numeric strings as decimals', () => {
    expect(n('10.50').text).toBe('10.5');
    expect(n('10.5000').text).toBe('10.5');
    expect(n(10.5).text).toBe('10.5');
    expect(n('007').text).toBe('7');
    expect(n('-0.00').text).toBe('0');
    expect(n('1e3').text).toBe('1000');
    expect(n(BigInt('12345678901234567890')).text).toBe('12345678901234567890');
    expect(n('123456789012345678901234567890.123456789').text).toBe(
      '123456789012345678901234567890.123456789',
    );
    expect(n('10.50').kind).toBe('number');
  });

  it('does not auto-convert booleans or boolean-like strings', () => {
    expect(n(true)).toMatchObject({ kind: 'string', text: 'true' });
    expect(n('t')).toMatchObject({ kind: 'string', text: 't' });
    expect(n(1)).toMatchObject({ kind: 'number', text: '1' });
    expect(valuesEqual(n(true), n(1), '0')).toBe(false);
    expect(valuesEqual(n('Y'), n(true), '0')).toBe(false);
  });

  it('normalizes timestamps from every engine to the same ISO UTC value (ms precision)', () => {
    const expected = '2025-06-03T23:59:59.999Z';
    const inputs: unknown[] = [
      new Date(expected), // pg / mysql2 / mssql Date objects
      '2025-06-03T23:59:59.999Z', // connector output
      '2025-06-03 23:59:59.999', // MySQL DATETIME(3) / Postgres timestamp text (UTC wall clock)
      '2025-06-03 23:59:59.999123', // Postgres microseconds → truncated to ms
      '2025-06-03T23:59:59.9990000', // SQL Server datetime2(7)
      '2025-06-03T23:59:59.999', // Snowflake TIMESTAMP_NTZ session format
      '2025-06-03T23:59:59.999+00:00', // Snowflake LTZ/TZ session format
      '2025-06-04T01:59:59.999+02:00', // same instant, other offset
      '2025-06-03T19:59:59.999-0400', // offset without colon
      '2025-06-03 23:59:59.999 +00:00', // SQL Server datetimeoffset text
    ];
    for (const v of inputs) expect(n(v), String(v)).toMatchObject({ kind: 'timestamp', text: expected });
  });

  it('fills missing seconds and fractions', () => {
    expect(n('2025-06-01 08:00').text).toBe('2025-06-01T08:00:00.000Z');
    expect(n('2025-06-01T08:00:00').text).toBe('2025-06-01T08:00:00.000Z');
  });

  it('keeps date-only values as YYYY-MM-DD', () => {
    expect(n('2025-06-01')).toMatchObject({ kind: 'string', text: '2025-06-01' });
  });

  it('leaves invalid date-like strings alone', () => {
    expect(n('2025-13-01 10:00:00').kind).toBe('string');
    expect(n('2025-02-30 10:00:00').kind).toBe('string');
  });

  it('applies trim and case-insensitivity to strings only for comparison', () => {
    expect(n('  Ana  ', { trim: true }).text).toBe('Ana');
    expect(n('  Ana  ').text).toBe('  Ana  ');
    const ci = n('ANA', { caseInsensitive: true });
    expect(ci.text).toBe('ANA');
    expect(ci.cmp).toBe(n('ana', { caseInsensitive: true }).cmp);
    expect(n(' 10.50 ', { trim: true })).toMatchObject({ kind: 'number', text: '10.5' });
  });

  it('converts binary to hex and objects to canonical JSON', () => {
    expect(n(Buffer.from([0xde, 0xad])).text).toBe('dead');
    expect(n({ b: 1, a: [2, { d: 1, c: 2 }] }).text).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });

  it('distinguishes the NULL sentinel from the string "NULL" and from empty string', () => {
    expect(valuesEqual(n(null), n('NULL'), '0')).toBe(false);
    expect(valuesEqual(n(null), n(''), '0')).toBe(false);
    expect(valuesEqual(n(null), n(null), '0')).toBe(true);
  });
});

describe('valuesEqual', () => {
  it('applies absolute numeric tolerance (inclusive)', () => {
    expect(valuesEqual(n('100.00'), n('100.01'), '0.01')).toBe(true);
    expect(valuesEqual(n('100.00'), n('100.011'), '0.01')).toBe(false);
    expect(valuesEqual(n('0.1'), n('0.2'), '0')).toBe(false);
    expect(valuesEqual(n('125.755'), n('125.76'), '0.01')).toBe(true);
  });

  it('compares precisely beyond float range', () => {
    expect(valuesEqual(n('9007199254740993'), n('9007199254740992'), '0')).toBe(false);
    expect(valuesEqual(n('0.30000000000000001'), n('0.3'), '0')).toBe(false);
  });

  it('does not treat a number and a non-numeric string as equal', () => {
    expect(valuesEqual(n('10'), n('ten'), '100')).toBe(false);
  });
});
