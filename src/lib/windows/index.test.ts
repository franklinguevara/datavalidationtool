import { describe, expect, it } from 'vitest';
import { bindWindow, formatWallClock, formatWallClockWithOffset, previousInterval, usesWindow, zonedMidnight, type ScheduleType, type TimeWindow } from './index';

const LA = 'America/Los_Angeles';
const AK = 'America/Anchorage';
const DARWIN = 'Australia/Darwin';
const HOUR = 3_600_000;

const iso = (w: TimeWindow | null) => (w ? [w.start.toISOString(), w.end.toISOString()] : null);
const pi = (scheduleType: ScheduleType, cronExpressions: string[], timezone: string, now: string) =>
  iso(previousInterval({ scheduleType, cronExpressions, timezone }, new Date(now)));

describe('previousInterval (§2.4 PREVIOUS_INTERVAL)', () => {
  it('MANUAL or no cron → null', () => {
    expect(pi('MANUAL', [], 'UTC', '2026-12-14T10:00:00Z')).toBeNull();
    expect(pi('MANUAL', ['0 * * * *'], 'UTC', '2026-12-14T10:00:00Z')).toBeNull();
    expect(pi('CUSTOM', [], 'UTC', '2026-12-14T10:00:00Z')).toBeNull();
    expect(pi('CUSTOM', ['  '], 'UTC', '2026-12-14T10:00:00Z')).toBeNull();
  });

  it('hourly at 10:00 → 09:00–10:00 (a fire exactly at now counts)', () => {
    expect(pi('EVERY_N_HOURS', ['0 */1 * * *'], 'UTC', '2026-12-14T10:00:00Z')).toEqual(['2026-12-14T09:00:00.000Z', '2026-12-14T10:00:00.000Z']);
    expect(pi('EVERY_N_HOURS', ['0 */1 * * *'], 'UTC', '2026-12-14T10:59:59Z')).toEqual(['2026-12-14T09:00:00.000Z', '2026-12-14T10:00:00.000Z']);
    expect(pi('EVERY_N_HOURS', ['0 */1 * * *'], 'UTC', '2026-12-14T09:59:59.999Z')).toEqual(['2026-12-14T08:00:00.000Z', '2026-12-14T09:00:00.000Z']);
  });

  it('every 4 hours at :15 in Los Angeles', () => {
    // 10:00 PST = 18:00Z → last fire 08:15 PST (16:15Z), previous 04:15 PST (12:15Z)
    expect(pi('EVERY_N_HOURS', ['15 */4 * * *'], LA, '2026-12-14T18:00:00Z')).toEqual(['2026-12-14T12:15:00.000Z', '2026-12-14T16:15:00.000Z']);
  });

  it('twice daily: 18:00 the previous day → 06:00 today (one or two expressions)', () => {
    const want = ['2026-12-14T02:00:00.000Z', '2026-12-14T14:00:00.000Z']; // 18:00 PST Dec 13 → 06:00 PST Dec 14
    expect(pi('TWICE_DAILY', ['0 6,18 * * *'], LA, '2026-12-14T18:00:00Z')).toEqual(want);
    expect(pi('TWICE_DAILY', ['0 6 * * *', '0 18 * * *'], LA, '2026-12-14T18:00:00Z')).toEqual(want);
    // after 18:00: 06:00 → 18:00 today
    expect(pi('TWICE_DAILY', ['0 6 * * *', '30 18 * * *'], LA, '2026-12-15T03:00:00Z')).toEqual(['2026-12-14T14:00:00.000Z', '2026-12-15T02:30:00.000Z']);
  });

  it('daily → the previous calendar day, 00:00–24:00 local', () => {
    // Daily 06:00 LA, run on Dec 14 at 10:00 PST → Dec 13 00:00 PST → Dec 14 00:00 PST
    expect(pi('DAILY', ['0 6 * * *'], LA, '2026-12-14T18:00:00Z')).toEqual(['2026-12-13T08:00:00.000Z', '2026-12-14T08:00:00.000Z']);
    // Before today's fire (05:00 PST): the last fire was Dec 13 06:00 → Dec 12
    expect(pi('DAILY', ['0 6 * * *'], LA, '2026-12-14T13:00:00Z')).toEqual(['2026-12-12T08:00:00.000Z', '2026-12-13T08:00:00.000Z']);
    // Daily at midnight
    expect(pi('DAILY', ['0 0 * * *'], 'UTC', '2026-12-14T00:00:00Z')).toEqual(['2026-12-13T00:00:00.000Z', '2026-12-14T00:00:00.000Z']);
    // A CUSTOM cron that fires once a day is daily too
    expect(pi('CUSTOM', ['30 23 * * *'], 'UTC', '2026-12-14T23:45:00Z')).toEqual(['2026-12-13T00:00:00.000Z', '2026-12-14T00:00:00.000Z']);
  });

  it('custom cron: every 15 minutes; weekdays only spans the weekend', () => {
    expect(pi('CUSTOM', ['*/15 * * * *'], 'UTC', '2026-12-14T10:07:00Z')).toEqual(['2026-12-14T09:45:00.000Z', '2026-12-14T10:00:00.000Z']);
    // Mon Dec 14 2026, weekdays 06:00 → Fri 06:00 → Mon 06:00 (not one day apart: not the daily rule)
    expect(pi('CUSTOM', ['0 6 * * 1-5'], 'UTC', '2026-12-14T10:00:00Z')).toEqual(['2026-12-11T06:00:00.000Z', '2026-12-14T06:00:00.000Z']);
  });

  describe('DST', () => {
    it('Los Angeles spring forward (Mar 8 2026): daily window is 23 h', () => {
      const w = previousInterval({ scheduleType: 'DAILY', cronExpressions: ['0 6 * * *'], timezone: LA }, new Date('2026-03-09T17:00:00Z'))!;
      expect(iso(w)).toEqual(['2026-03-08T08:00:00.000Z', '2026-03-09T07:00:00.000Z']);
      expect(w.end.getTime() - w.start.getTime()).toBe(23 * HOUR);
    });

    it('Los Angeles fall back (Nov 1 2026): daily window is 25 h', () => {
      const w = previousInterval({ scheduleType: 'DAILY', cronExpressions: ['0 6 * * *'], timezone: LA }, new Date('2026-11-02T18:00:00Z'))!;
      expect(iso(w)).toEqual(['2026-11-01T07:00:00.000Z', '2026-11-02T08:00:00.000Z']);
      expect(w.end.getTime() - w.start.getTime()).toBe(25 * HOUR);
    });

    it('Los Angeles hourly across the skipped 02:00 hour', () => {
      // 03:30 PDT = 10:30Z; last fire 03:00 PDT (10:00Z); the one before is 01:00 PST (09:00Z)
      expect(pi('EVERY_N_HOURS', ['0 */1 * * *'], LA, '2026-03-08T10:30:00Z')).toEqual(['2026-03-08T09:00:00.000Z', '2026-03-08T10:00:00.000Z']);
    });

    it('Los Angeles hourly windows around the repeated 01:00 hour never go backwards', () => {
      for (const now of ['2026-11-01T08:30:00Z', '2026-11-01T09:30:00Z', '2026-11-01T10:30:00Z']) {
        const w = previousInterval({ scheduleType: 'EVERY_N_HOURS', cronExpressions: ['0 */1 * * *'], timezone: LA }, new Date(now))!;
        expect(w.start.getTime()).toBeLessThan(w.end.getTime());
        expect(w.end.getTime()).toBeLessThanOrEqual(new Date(now).getTime());
        expect(w.end.getTime() - w.start.getTime()).toBeLessThanOrEqual(2 * HOUR);
      }
    });

    it('Anchorage spring forward and fall back: 23 h and 25 h days', () => {
      const spring = previousInterval({ scheduleType: 'DAILY', cronExpressions: ['0 6 * * *'], timezone: AK }, new Date('2026-03-09T18:00:00Z'))!;
      expect(iso(spring)).toEqual(['2026-03-08T09:00:00.000Z', '2026-03-09T08:00:00.000Z']);
      const fall = previousInterval({ scheduleType: 'DAILY', cronExpressions: ['0 6 * * *'], timezone: AK }, new Date('2026-11-02T19:00:00Z'))!;
      expect(iso(fall)).toEqual(['2026-11-01T08:00:00.000Z', '2026-11-02T09:00:00.000Z']);
      expect(fall.end.getTime() - fall.start.getTime()).toBe(25 * HOUR);
    });

    it('Anchorage hourly across the skipped hour', () => {
      // 03:30 AKDT = 11:30Z → 01:00 AKST (10:00Z) – 03:00 AKDT (11:00Z)
      expect(pi('EVERY_N_HOURS', ['0 */1 * * *'], AK, '2026-03-08T11:30:00Z')).toEqual(['2026-03-08T10:00:00.000Z', '2026-03-08T11:00:00.000Z']);
    });

    it('Darwin (UTC+9:30, no DST): the same dates give a plain 24 h day', () => {
      const w = previousInterval({ scheduleType: 'DAILY', cronExpressions: ['0 6 * * *'], timezone: DARWIN }, new Date('2026-03-09T00:30:00Z'))!;
      expect(iso(w)).toEqual(['2026-03-07T14:30:00.000Z', '2026-03-08T14:30:00.000Z']);
      expect(w.end.getTime() - w.start.getTime()).toBe(24 * HOUR);
      expect(pi('EVERY_N_HOURS', ['0 */1 * * *'], DARWIN, '2026-03-07T18:00:00Z')).toEqual(['2026-03-07T16:30:00.000Z', '2026-03-07T17:30:00.000Z']);
    });
  });
});

describe('wall-clock helpers', () => {
  it('formatWallClock', () => {
    expect(formatWallClock(new Date('2026-12-14T08:00:00Z'), LA)).toBe('2026-12-14 00:00:00');
    expect(formatWallClock(new Date('2026-07-01T07:05:09Z'), LA)).toBe('2026-07-01 00:05:09');
    expect(formatWallClock(new Date('2026-12-14T00:00:00Z'), 'UTC')).toBe('2026-12-14 00:00:00');
    expect(formatWallClock(new Date('2026-12-13T14:30:00Z'), DARWIN)).toBe('2026-12-14 00:00:00');
  });
  it('formatWallClockWithOffset across DST and half-hour zones', () => {
    expect(formatWallClockWithOffset(new Date('2026-02-01T06:00:00Z'), 'America/Chicago')).toBe('2026-02-01 00:00:00-06:00');
    expect(formatWallClockWithOffset(new Date('2026-01-15T08:00:00Z'), LA)).toBe('2026-01-15 00:00:00-08:00');
    expect(formatWallClockWithOffset(new Date('2026-07-15T07:00:00Z'), LA)).toBe('2026-07-15 00:00:00-07:00');
    // around the LA spring-forward instant (2026-03-08 10:00Z)
    expect(formatWallClockWithOffset(new Date('2026-03-08T09:59:59Z'), LA)).toBe('2026-03-08 01:59:59-08:00');
    expect(formatWallClockWithOffset(new Date('2026-03-08T10:00:00Z'), LA)).toBe('2026-03-08 03:00:00-07:00');
    // the repeated 01:00 hour on fall back (2026-11-01) is told apart by the offset
    expect(formatWallClockWithOffset(new Date('2026-11-01T08:30:00Z'), LA)).toBe('2026-11-01 01:30:00-07:00');
    expect(formatWallClockWithOffset(new Date('2026-11-01T09:30:00Z'), LA)).toBe('2026-11-01 01:30:00-08:00');
    expect(formatWallClockWithOffset(new Date('2026-01-15T09:00:00Z'), AK)).toBe('2026-01-15 00:00:00-09:00');
    expect(formatWallClockWithOffset(new Date('2026-07-15T08:00:00Z'), AK)).toBe('2026-07-15 00:00:00-08:00');
    expect(formatWallClockWithOffset(new Date('2026-12-13T14:30:00Z'), DARWIN)).toBe('2026-12-14 00:00:00+09:30');
    expect(formatWallClockWithOffset(new Date('2026-12-14T00:00:00Z'), 'UTC')).toBe('2026-12-14 00:00:00+00:00');
    expect(formatWallClockWithOffset(new Date('2026-12-14T00:00:00Z'), 'Asia/Kathmandu')).toBe('2026-12-14 05:45:00+05:45');
  });

  it('zonedMidnight', () => {
    expect(zonedMidnight(2026, 3, 8, LA).toISOString()).toBe('2026-03-08T08:00:00.000Z');
    expect(zonedMidnight(2026, 3, 9, LA).toISOString()).toBe('2026-03-09T07:00:00.000Z');
    expect(zonedMidnight(2026, 1, 1, DARWIN).toISOString()).toBe('2025-12-31T14:30:00.000Z');
  });
});

describe('usesWindow', () => {
  it('detects placeholders in code only', () => {
    expect(usesWindow('SELECT * FROM t WHERE ts >= {{window_start}}')).toBe(true);
    expect(usesWindow('SELECT * FROM t WHERE ts < {{ WINDOW_END }}')).toBe(true);
    expect(usesWindow("SELECT '{{window_start}}' FROM t -- {{window_end}}")).toBe(false);
    expect(usesWindow('SELECT 1 /* {{window_end}} */')).toBe(false);
    expect(usesWindow('SELECT 1')).toBe(false);
  });
});

describe('bindWindow (A6)', () => {
  const w: TimeWindow = { start: new Date('2026-12-14T09:00:00Z'), end: new Date('2026-12-14T10:00:00Z') };
  const sql = "SELECT * FROM t WHERE ts >= {{window_start}} AND ts < {{ window_end }} AND note <> '{{window_start}}' -- {{window_end}}";
  const tail = " AND note <> '{{window_start}}' -- {{window_end}}";

  it('POSTGRES: $n per occurrence, wall clock with the UTC offset', () => {
    const r = bindWindow(sql, 'POSTGRES', w, LA);
    expect(r.sql).toBe(`SELECT * FROM t WHERE ts >= $1 AND ts < $2${tail}`);
    expect(r.params).toEqual(['2026-12-14 01:00:00-08:00', '2026-12-14 02:00:00-08:00']);
  });

  it('POSTGRES offset follows DST and non-hour zones', () => {
    const summer: TimeWindow = { start: new Date('2026-07-01T16:00:00Z'), end: new Date('2026-07-01T17:00:00Z') };
    expect(bindWindow('SELECT {{window_start}}', 'POSTGRES', summer, LA).params).toEqual(['2026-07-01 09:00:00-07:00']);
    expect(bindWindow('SELECT {{window_start}}', 'POSTGRES', summer, 'Australia/Darwin').params).toEqual(['2026-07-02 01:30:00+09:30']);
    expect(bindWindow('SELECT {{window_start}}', 'POSTGRES', summer, 'UTC').params).toEqual(['2026-07-01 16:00:00+00:00']);
  });

  it('POSTGRES: start and end of one window can have different offsets (LA spring forward)', () => {
    const day = previousInterval({ scheduleType: 'DAILY', cronExpressions: ['0 6 * * *'], timezone: LA }, new Date('2026-03-09T17:00:00Z'))!;
    const q = 'SELECT {{window_start}}, {{window_end}}';
    expect(bindWindow(q, 'POSTGRES', day, LA).params).toEqual(['2026-03-08 00:00:00-08:00', '2026-03-09 00:00:00-07:00']);
    expect(bindWindow(q, 'MYSQL', day, LA).params).toEqual(['2026-03-08 00:00:00', '2026-03-09 00:00:00']);
  });

  it('MYSQL and SNOWFLAKE: ? per occurrence, wall-clock strings in the timezone', () => {
    for (const engine of ['MYSQL', 'SNOWFLAKE'] as const) {
      const r = bindWindow(sql, engine, w, LA);
      expect(r.sql).toBe(`SELECT * FROM t WHERE ts >= ? AND ts < ?${tail}`);
      expect(r.params).toEqual(['2026-12-14 01:00:00', '2026-12-14 02:00:00']);
    }
  });

  it('MSSQL: @pN', () => {
    const r = bindWindow(sql, 'MSSQL', w, 'UTC');
    expect(r.sql).toBe(`SELECT * FROM t WHERE ts >= @p1 AND ts < @p2${tail}`);
    expect(r.params).toEqual(['2026-12-14 09:00:00', '2026-12-14 10:00:00']);
  });

  it('ORACLE: :pN', () => {
    const r = bindWindow(sql, 'ORACLE', w, DARWIN);
    expect(r.sql).toBe(`SELECT * FROM t WHERE ts >= :p1 AND ts < :p2${tail}`);
    expect(r.params).toEqual(['2026-12-14 18:30:00', '2026-12-14 19:30:00']);
  });

  it('repeated and reordered placeholders: one param per marker, in occurrence order', () => {
    const q = 'SELECT {{window_end}} AS e, {{window_start}} AS s WHERE ts BETWEEN {{window_start}} AND {{window_end}}';
    const pg = bindWindow(q, 'POSTGRES', w, 'UTC');
    expect(pg.sql).toBe('SELECT $1 AS e, $2 AS s WHERE ts BETWEEN $3 AND $4');
    const [s0, e0] = ['2026-12-14 09:00:00+00:00', '2026-12-14 10:00:00+00:00'];
    expect(pg.params).toEqual([e0, s0, s0, e0]);
    const my = bindWindow(q, 'MYSQL', w, 'UTC');
    expect(my.sql).toBe('SELECT ? AS e, ? AS s WHERE ts BETWEEN ? AND ?');
    expect(my.params).toEqual(['2026-12-14 10:00:00', '2026-12-14 09:00:00', '2026-12-14 09:00:00', '2026-12-14 10:00:00']);
    expect(bindWindow(q, 'MSSQL', w, 'UTC').sql).toBe('SELECT @p1 AS e, @p2 AS s WHERE ts BETWEEN @p3 AND @p4');
    expect(bindWindow(q, 'ORACLE', w, 'UTC').sql).toBe('SELECT :p1 AS e, :p2 AS s WHERE ts BETWEEN :p3 AND :p4');
  });

  it('only window_end used: a single param', () => {
    const r = bindWindow('SELECT * FROM t WHERE ts < {{window_end}}', 'POSTGRES', w, 'UTC');
    expect(r).toEqual({ sql: 'SELECT * FROM t WHERE ts < $1', params: ['2026-12-14 10:00:00+00:00'] });
  });

  it('no placeholders: SQL unchanged, no params', () => {
    expect(bindWindow('SELECT 1', 'MSSQL', w, 'UTC')).toEqual({ sql: 'SELECT 1', params: [] });
  });

  it('follows the engine dialect for strings and comments', () => {
    // Postgres dollar quotes and MSSQL brackets hide placeholders; MySQL # comments too
    expect(bindWindow('SELECT $$ {{window_start}} $$, {{window_end}}', 'POSTGRES', w, 'UTC').sql).toBe('SELECT $$ {{window_start}} $$, $1');
    expect(bindWindow('SELECT [{{window_start}}], {{window_end}}', 'MSSQL', w, 'UTC').sql).toBe('SELECT [{{window_start}}], @p1');
    expect(bindWindow('SELECT {{window_end}} # {{window_start}}', 'MYSQL', w, 'UTC').sql).toBe('SELECT ? # {{window_start}}');
  });

  it('throws on an unknown placeholder', () => {
    expect(() => bindWindow('SELECT {{x}}', 'POSTGRES', w, 'UTC')).toThrow(/Unknown placeholder \{\{x\}\}/);
  });
});
