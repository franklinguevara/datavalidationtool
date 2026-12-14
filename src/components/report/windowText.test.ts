import { describe, expect, it } from 'vitest';
import { formatWindow, readWindow, formatTimeOfDay } from './windowText';

describe('run window text', () => {
  it('shows the date once on the same day, in the project timezone', () => {
    expect(
      formatWindow({ start: '2026-12-14T15:00:00Z', end: '2026-12-14T16:00:00Z' }, 'America/Chicago'),
    ).toBe('Dec 14, 09:00–10:00 CST');
  });

  it('shows both dates across midnight', () => {
    expect(
      formatWindow({ start: '2026-12-15T05:00:00Z', end: '2026-12-15T07:00:00Z' }, 'America/Chicago'),
    ).toBe('Dec 14, 23:00 – Dec 15, 01:00 CST');
  });

  it('adds years across a year end', () => {
    expect(formatWindow({ start: '2026-12-31T23:00:00Z', end: '2027-01-01T01:00:00Z' }, 'UTC')).toBe(
      'Dec 31, 2026, 23:00 – Jan 1, 2027, 01:00 UTC',
    );
  });

  it('names both zones across a DST change', () => {
    expect(
      formatWindow({ start: '2026-03-08T07:00:00Z', end: '2026-03-08T09:00:00Z' }, 'America/Chicago'),
    ).toBe('Mar 8, 01:00 CST–04:00 CDT');
  });

  it('reads the window from the run or its snapshot', () => {
    const w = { start: 'a', end: 'b' };
    expect(readWindow({ window: w })).toEqual(w);
    expect(readWindow({ snapshot: { window: w } })).toEqual(w);
    expect(readWindow({ window: null, snapshot: {} })).toBeNull();
    expect(readWindow({ snapshot: null })).toBeNull();
  });
});

describe('formatTimeOfDay', () => {
  it('shows the time and zone in the project timezone', () => {
    expect(formatTimeOfDay(new Date('2026-12-15T16:04:00Z'), 'America/Chicago')).toBe('10:04 CST');
  });
});
