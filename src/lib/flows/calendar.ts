/**
 * Business calendar (SPEC_FLOW_HEALTH §5 BusinessCalendar, §6.1). Pure and clock-injected: the caller passes
 * the instant. Triage is due "one business day" after the problem opened: the same local time on the next
 * workday. A problem that opens on a weekend or holiday starts counting at 00:00 of the next workday (D-141).
 */
import { wallClock, zonedTime } from '../windows';

export interface Calendar {
  /** ISO weekdays that are workdays: 1 = Monday … 7 = Sunday. */
  workdays: readonly number[];
  /** Local dates that are not workdays, 'YYYY-MM-DD'. */
  holidays: readonly string[];
  timezone: string;
}

export const DEFAULT_WORKDAYS: readonly number[] = [1, 2, 3, 4, 5];

interface Day {
  y: number;
  mo: number;
  d: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (x: Day) => `${x.y}-${pad(x.mo)}-${pad(x.d)}`;
const isoWeekday = (x: Day) => ((new Date(Date.UTC(x.y, x.mo - 1, x.d)).getUTCDay() + 6) % 7) + 1;
const nextDay = (x: Day): Day => {
  const t = new Date(Date.UTC(x.y, x.mo - 1, x.d + 1));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

function workday(x: Day, cal: Calendar): boolean {
  return cal.workdays.includes(isoWeekday(x)) && !cal.holidays.includes(iso(x));
}

function nextWorkday(x: Day, cal: Calendar): Day {
  let d = nextDay(x);
  for (let i = 0; i < 400 && !workday(d, cal); i++) d = nextDay(d);
  if (!workday(d, cal)) throw new Error('The business calendar has no workdays');
  return d;
}

/** Whether the instant falls on a workday in the calendar's zone. */
export function isWorkday(at: Date, cal: Calendar): boolean {
  return workday(wallClock(at, cal.timezone), cal);
}

/** `n` business days after `at` (n ≥ 1). */
export function addBusinessDays(at: Date, n: number, cal: Calendar): Date {
  if (!cal.workdays.length) throw new Error('The business calendar has no workdays');
  const w = wallClock(at, cal.timezone);
  let day: Day = { y: w.y, mo: w.mo, d: w.d };
  let time = { h: w.h, mi: w.mi, s: w.s };
  if (!workday(day, cal)) {
    day = nextWorkday(day, cal);
    time = { h: 0, mi: 0, s: 0 };
  }
  for (let i = 0; i < n; i++) day = nextWorkday(day, cal);
  return zonedTime({ ...day, ...time }, cal.timezone);
}
