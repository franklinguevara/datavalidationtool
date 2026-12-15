import { describe, expect, it } from 'vitest';
import { addBusinessDays, DEFAULT_WORKDAYS, isWorkday, type Calendar } from './calendar';

const utc: Calendar = { workdays: DEFAULT_WORKDAYS, holidays: [], timezone: 'UTC' };
const at = (iso: string) => new Date(iso);

describe('business calendar (FH §6.1: one business day)', () => {
  it('a workday problem is due at the same time on the next workday', () => {
    expect(addBusinessDays(at('2026-12-03T04:00:00Z'), 1, utc)).toEqual(at('2026-12-04T04:00:00Z')); // Thu → Fri
    expect(addBusinessDays(at('2026-12-04T16:30:00Z'), 1, utc)).toEqual(at('2026-12-07T16:30:00Z')); // Fri → Mon
    expect(addBusinessDays(at('2026-12-01T09:00:00Z'), 3, utc)).toEqual(at('2026-12-04T09:00:00Z'));
  });

  it('a problem opened on a weekend or holiday counts from the start of the next workday', () => {
    expect(addBusinessDays(at('2026-12-05T10:00:00Z'), 1, utc)).toEqual(at('2026-12-08T00:00:00Z')); // Sat → Mon 00:00 + 1
    const xmas: Calendar = { ...utc, holidays: ['2026-12-25'] };
    expect(addBusinessDays(at('2026-12-24T12:00:00Z'), 1, xmas)).toEqual(at('2026-12-28T12:00:00Z')); // Thu → (Fri holiday) Mon
    expect(addBusinessDays(at('2026-12-25T12:00:00Z'), 1, xmas)).toEqual(at('2026-12-29T00:00:00Z')); // holiday → Mon 00:00 + 1
  });

  it('works in the calendar time zone, across a DST change', () => {
    const ak: Calendar = { workdays: DEFAULT_WORKDAYS, holidays: [], timezone: 'America/Anchorage' };
    // Friday 2026-03-06 17:00 Alaska (AKST, UTC−9) → Monday 2026-03-09 17:00 (AKDT, UTC−8): DST began on Sunday.
    expect(addBusinessDays(at('2026-03-07T02:00:00Z'), 1, ak)).toEqual(at('2026-03-10T01:00:00Z'));
    // 23:30 on Thursday in Puerto Rico is already Friday in UTC; the local day decides.
    const pr: Calendar = { workdays: DEFAULT_WORKDAYS, holidays: ['2026-12-04'], timezone: 'America/Puerto_Rico' };
    expect(isWorkday(at('2026-12-04T03:30:00Z'), pr)).toBe(true); // Thu 23:30 local
    expect(addBusinessDays(at('2026-12-04T03:30:00Z'), 1, pr)).toEqual(at('2026-12-08T03:30:00Z')); // Fri is a holiday → Mon 23:30
  });

  it('custom workdays (a six-day week) and a calendar with no workday are handled', () => {
    const six: Calendar = { ...utc, workdays: [1, 2, 3, 4, 5, 6] };
    expect(addBusinessDays(at('2026-12-04T08:00:00Z'), 1, six)).toEqual(at('2026-12-05T08:00:00Z')); // Fri → Sat
    expect(() => addBusinessDays(at('2026-12-04T08:00:00Z'), 1, { ...utc, workdays: [] })).toThrow(/no workdays/);
  });
});
