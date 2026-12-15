/**
 * Time windows (SPEC_MONITORS_AND_RULES §2.4, A6). Pure: no I/O, no framework imports.
 *
 * `{{window_start}}` / `{{window_end}}` in check SQL become bind parameters, never string substitution.
 * Markers are numbered per occurrence (`$1..$n`, `@p1..@pn`, `:p1..:pn`, `?`); `params[i]` is the value of
 * the (i+1)-th marker, so a query using only one of the two placeholders, or one placeholder several
 * times, binds correctly on every engine.
 */
import { CronExpressionParser } from 'cron-parser';
import { DIALECTS, ORACLE_DIALECT, tokenize, type Dialect, type Token } from '../sql-parser/lexer';

export type Engine = 'POSTGRES' | 'MYSQL' | 'MSSQL' | 'SNOWFLAKE' | 'ORACLE';
export interface TimeWindow {
  start: Date;
  end: Date;
}

export type ScheduleType = 'MANUAL' | 'DAILY' | 'TWICE_DAILY' | 'EVERY_N_HOURS' | 'CUSTOM';

const WINDOW_NAMES = new Set(['window_start', 'window_end']);

const ENGINE_DIALECT: Record<Engine, Dialect> = {
  POSTGRES: DIALECTS.find((d) => d.name === 'postgres')!,
  MYSQL: DIALECTS.find((d) => d.name === 'mysql')!,
  MSSQL: DIALECTS.find((d) => d.name === 'mssql')!,
  SNOWFLAKE: DIALECTS.find((d) => d.name === 'snowflake')!,
  ORACLE: ORACLE_DIALECT,
};

const placeholders = (sql: string, d: Dialect): Token[] => tokenize(sql, d).filter((t) => t.kind === 'placeholder');

/** True when the SQL uses either placeholder (outside literals/comments) under any dialect. */
export function usesWindow(sql: string): boolean {
  return [...DIALECTS, ORACLE_DIALECT].some((d) => placeholders(sql, d).some((t) => WINDOW_NAMES.has(t.value)));
}

// ---------------------------------------------------------------------------------------------
// Wall-clock helpers

export interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Wall-clock time of `date` in `tz`. */
export function wallClock(date: Date, tz: string): Wall {
  const p: Record<string, number> = {};
  for (const part of formatter(tz).formatToParts(date)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour! % 24, mi: p.minute!, s: p.second! };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** 'YYYY-MM-DD HH:mm:ss' wall-clock time of `date` in `tz`. */
export function formatWallClock(date: Date, tz: string): string {
  const w = wallClock(date, tz);
  return `${pad(w.y, 4)}-${pad(w.mo)}-${pad(w.d)} ${pad(w.h)}:${pad(w.mi)}:${pad(w.s)}`;
}

/**
 * POSTGRES bind value: the wall clock in `tz` plus that instant's UTC offset, 'YYYY-MM-DD HH:mm:ss±HH:MM'.
 * Cast to timestamp (no time zone) PostgreSQL drops the offset and keeps the project-zone wall clock;
 * cast to timestamptz it is the exact instant. So both column types compare correctly.
 */
export function formatWallClockWithOffset(date: Date, tz: string): string {
  const off = Math.round(offsetAt(date.getTime(), tz) / 60000);
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return `${formatWallClock(date, tz)}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** UTC offset of `tz` at instant `t`, in ms (whole seconds). */
function offsetAt(t: number, tz: string): number {
  const w = wallClock(new Date(t), tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(t / 1000) * 1000;
}

/** The instant of local midnight starting calendar day y-mo-d in `tz`. */
export function zonedMidnight(y: number, mo: number, d: number, tz: string): Date {
  return zonedTime({ y, mo, d, h: 0, mi: 0, s: 0 }, tz);
}

/** The instant of wall-clock time `w` in `tz` (a time skipped by a DST change lands an hour later). */
export function zonedTime(w: Wall, tz: string): Date {
  const guess = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  const first = guess - offsetAt(guess, tz);
  return new Date(guess - offsetAt(first, tz));
}

// ---------------------------------------------------------------------------------------------
// PREVIOUS_INTERVAL

function latestFire(crons: string[], tz: string, before: Date): Date | null {
  let best: number | null = null;
  for (const cron of crons) {
    const it = CronExpressionParser.parse(cron, { currentDate: before, tz });
    const t = it.prev().toDate().getTime();
    if (best === null || t > best) best = t;
  }
  return best === null ? null : new Date(best);
}

/**
 * §2.4 PREVIOUS_INTERVAL from the project's schedule. null when the schedule is MANUAL / has no cron.
 * end = the latest fire ≤ now (across all expressions, in `timezone`); start = the fire before it. A schedule
 * firing once a day (the fire before `end` is at the same wall-clock time on the previous calendar day) gets
 * the previous calendar day instead: 00:00–24:00 in `timezone` (23 h or 25 h on DST change days).
 */
export function previousInterval(
  s: { scheduleType: ScheduleType; cronExpressions: string[]; timezone: string },
  now: Date,
): TimeWindow | null {
  const crons = s.cronExpressions.map((c) => c.trim()).filter(Boolean);
  if (s.scheduleType === 'MANUAL' || crons.length === 0) return null;
  const end = latestFire(crons, s.timezone, new Date(now.getTime() + 1)); // prev() is strictly before
  if (!end) return null;
  const start = latestFire(crons, s.timezone, end)!;

  const we = wallClock(end, s.timezone);
  const ws = wallClock(start, s.timezone);
  const dayBefore = new Date(Date.UTC(we.y, we.mo - 1, we.d - 1));
  const daily =
    ws.h === we.h &&
    ws.mi === we.mi &&
    ws.y === dayBefore.getUTCFullYear() &&
    ws.mo === dayBefore.getUTCMonth() + 1 &&
    ws.d === dayBefore.getUTCDate();
  if (daily) {
    return {
      start: zonedMidnight(dayBefore.getUTCFullYear(), dayBefore.getUTCMonth() + 1, dayBefore.getUTCDate(), s.timezone),
      end: zonedMidnight(we.y, we.mo, we.d, s.timezone),
    };
  }
  return { start, end };
}

// ---------------------------------------------------------------------------------------------
// Binding

function marker(engine: Engine, n: number): string {
  switch (engine) {
    case 'POSTGRES':
      return `$${n}`;
    case 'MSSQL':
      return `@p${n}`;
    case 'ORACLE':
      return `:p${n}`;
    default:
      return '?';
  }
}

/**
 * Replaces placeholders with the engine's bind syntax and returns the params in order (one per marker).
 * POSTGRES gets the wall clock with its UTC offset (formatWallClockWithOffset: right for timestamp and
 * timestamptz columns; a JS Date would be sent in the Node process's zone); the other engines get the wall-clock time in `timezone` as
 * 'YYYY-MM-DD HH:mm:ss' (§2.4: columns without a time zone hold the project-zone wall clock).
 * Placeholders inside string literals and comments are left alone. Throws on an unknown placeholder
 * (the checks parser rejects those before they are stored).
 */
export function bindWindow(sql: string, engine: Engine, w: TimeWindow, timezone: string): { sql: string; params: unknown[] } {
  const value = (d: Date): unknown => (engine === 'POSTGRES' ? formatWallClockWithOffset(d, timezone) : formatWallClock(d, timezone));
  const tokens = placeholders(sql, ENGINE_DIALECT[engine]);
  let out = '';
  let last = 0;
  const params: unknown[] = [];
  for (const t of tokens) {
    if (!WINDOW_NAMES.has(t.value)) {
      throw new Error(`Unknown placeholder ${sql.slice(t.start, t.end)}: only {{window_start}} and {{window_end}} are supported`);
    }
    params.push(value(t.value === 'window_start' ? w.start : w.end));
    out += sql.slice(last, t.start) + marker(engine, params.length);
    last = t.end;
  }
  out += sql.slice(last);
  return { sql: out, params };
}

// ---------------------------------------------------------------------------------------------
// Monitor windows (MR §2.4)

export type WindowMode = 'NONE' | 'PREVIOUS_INTERVAL' | 'ROLLING';
export interface WindowConfig {
  /** ROLLING: length of the window. */
  rollingMinutes?: number;
  /** Shifts the window back to allow for late postings (default 0). */
  lagMinutes?: number;
}
export interface MonitorWindowSettings {
  windowMode: WindowMode;
  windowConfig: WindowConfig | null;
  scheduleType: ScheduleType;
  cronExpressions: string[];
  timezone: string;
}

const MINUTE = 60_000;
const MAX_CUSTOM_WINDOW_DAYS = 366;

/**
 * The window a monitor run binds, fixed at `now` (the run's start, or the schedule tick).
 * - NONE → null (queries run as written).
 * - PREVIOUS_INTERVAL → the schedule's interval that just ended (`previousInterval`), shifted back by lag;
 *   null when the monitor has no schedule (manual only).
 * - ROLLING → [now − lag − rollingMinutes, now − lag), whole seconds.
 */
export function monitorWindow(m: MonitorWindowSettings, now: Date): TimeWindow | null {
  const lag = (m.windowConfig?.lagMinutes ?? 0) * MINUTE;
  if (m.windowMode === 'NONE') return null;
  if (m.windowMode === 'ROLLING') {
    const minutes = m.windowConfig?.rollingMinutes;
    if (!minutes || minutes <= 0) throw new Error('ROLLING window needs rollingMinutes > 0');
    const end = Math.floor(now.getTime() / 1000) * 1000 - lag;
    return { start: new Date(end - minutes * MINUTE), end: new Date(end) };
  }
  const w = previousInterval(m, now);
  return w ? { start: new Date(w.start.getTime() - lag), end: new Date(w.end.getTime() - lag) } : null;
}

/** "Run now → Custom window": null when the range is usable, otherwise why not. */
export function customWindowProblem(w: TimeWindow, now: Date): string | null {
  if (!(w.end.getTime() > w.start.getTime())) return 'The window end must be after its start';
  if (w.start.getTime() > now.getTime()) return 'The window cannot start in the future';
  if (w.end.getTime() - w.start.getTime() > MAX_CUSTOM_WINDOW_DAYS * 86_400_000) return `A custom window can cover at most ${MAX_CUSTOM_WINDOW_DAYS} days`;
  return null;
}

/**
 * The instant of a zone-less timestamp text read as wall-clock time in `tz` (MR §2.4: columns without a
 * time zone hold the monitor-zone wall clock). Text with an offset or `Z` is exact. null if unreadable.
 */
export function instantOfTimestamp(text: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i.exec(text.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s = '0', frac = '', zone] = m;
  const ms = +(frac + '000').slice(0, 3);
  const asUtc = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s, ms);
  if (Number.isNaN(asUtc)) return null;
  if (zone) {
    if (zone.toUpperCase() === 'Z') return new Date(asUtc);
    const sign = zone[0] === '-' ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    return new Date(asUtc - sign * (+digits.slice(0, 2) * 60 + +(digits.slice(2, 4) || '0')) * 60_000);
  }
  const first = asUtc - offsetAt(asUtc, tz);
  return new Date(asUtc - offsetAt(first, tz));
}
