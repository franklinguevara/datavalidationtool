import { describe, expect, it } from 'vitest';
import { freshnessSqlProblems, freshnessVerdict, nextFreshnessAttempt } from './freshness';

const res = (name: string, v: unknown, rows = 1) => ({ columns: [{ name }], rows: Array.from({ length: rows }, () => [v]) });
const at = new Date('2026-03-01T10:00:00Z');

describe('freshnessVerdict (MR §2.5)', () => {
  it.each([true, 'true', 't', 1, '1', 'YES'])('ready = %s → ready', (v) => {
    expect(freshnessVerdict(res('READY', v), at, 'UTC').ready).toBe(true);
  });
  it.each([false, 'false', 'f', 0, '0', null])('ready = %s → not ready', (v) => {
    expect(freshnessVerdict(res('ready', v), at, 'UTC').ready).toBe(false);
  });
  it('ready of another type is invalid', () => {
    expect(freshnessVerdict(res('ready', 'maybe'), at, 'UTC').ready).toBe('invalid');
  });
  it('last_loaded_at at or after the threshold → ready', () => {
    expect(freshnessVerdict(res('last_loaded_at', '2026-03-01T10:00:00Z'), at, 'UTC').ready).toBe(true);
    expect(freshnessVerdict(res('last_loaded_at', '2026-03-01 10:05:00+00:00'), at, 'UTC').ready).toBe(true);
  });
  it('last_loaded_at before the threshold → not ready, with detail', () => {
    const v = freshnessVerdict(res('last_loaded_at', '2026-03-01T09:59:59.999Z'), at, 'UTC');
    expect(v).toEqual({ ready: false, detail: 'last_loaded_at 2026-03-01T09:59:59.999Z < 2026-03-01T10:00:00.000Z' });
  });
  it('a zone-less last_loaded_at is read in the monitor time zone', () => {
    // 04:30 in Chicago (CST, -06:00) = 10:30Z → ready; read as UTC it would not be.
    expect(freshnessVerdict(res('last_loaded_at', '2026-03-01 04:30:00'), at, 'America/Chicago').ready).toBe(true);
    expect(freshnessVerdict(res('last_loaded_at', '2026-03-01 04:30:00'), at, 'UTC').ready).toBe(false);
  });
  it('null last_loaded_at → not ready', () => {
    expect(freshnessVerdict(res('last_loaded_at', null), at, 'UTC').ready).toBe(false);
  });
  it('a non-timestamp last_loaded_at is invalid', () => {
    expect(freshnessVerdict(res('last_loaded_at', 'yesterday'), at, 'UTC').ready).toBe('invalid');
  });
  it('zero or several rows, or no known column, are invalid', () => {
    expect(freshnessVerdict(res('ready', true, 0), at, 'UTC').ready).toBe('invalid');
    expect(freshnessVerdict(res('ready', true, 2), at, 'UTC').ready).toBe('invalid');
    expect(freshnessVerdict(res('loaded', true), at, 'UTC')).toEqual({ ready: 'invalid', detail: expect.stringMatching(/ready or last_loaded_at/) });
  });
});

describe('freshnessSqlProblems', () => {
  it('accepts one SELECT, with window placeholders', () => {
    expect(freshnessSqlProblems('SELECT MAX(loaded_at) AS last_loaded_at FROM etl.load_log WHERE d < {{window_end}};')).toEqual([]);
  });
  it('rejects writes and several statements', () => {
    expect(freshnessSqlProblems('DELETE FROM t').join(' ')).toMatch(/SELECT or WITH/);
    expect(freshnessSqlProblems('SELECT 1; SELECT 2').join(' ')).toMatch(/More than one statement/);
  });
});

describe('nextFreshnessAttempt', () => {
  const start = new Date('2026-03-01T10:00:00Z');
  const cfg = { retryEveryMinutes: 15, maxWaitMinutes: 60 };
  it('schedules the next attempt while it fits in the max wait', () => {
    expect(nextFreshnessAttempt(start, start, cfg)?.toISOString()).toBe('2026-03-01T10:15:00.000Z');
    expect(nextFreshnessAttempt(start, new Date('2026-03-01T10:45:00Z'), cfg)?.toISOString()).toBe('2026-03-01T11:00:00.000Z');
  });
  it('gives up when the next attempt would be after the max wait', () => {
    expect(nextFreshnessAttempt(start, new Date('2026-03-01T10:45:01Z'), cfg)).toBeNull();
  });
});
