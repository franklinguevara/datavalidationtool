import { describe, expect, it } from 'vitest';
import {
  describeSchedule,
  isHighFrequency,
  nextRunTimes,
  toCronExpressions,
  validateCron,
  type ScheduleConfig,
} from './schedule';
import { scheduleConfigSchema } from './validation/schedule';

const FROM = new Date('2026-12-07T10:00:00Z');
const iso = (d: Date[]) => d.map((x) => x.toISOString());

describe('toCronExpressions (SPEC §7.1)', () => {
  it.each<[ScheduleConfig, string[]]>([
    [{ type: 'MANUAL' }, []],
    [{ type: 'DAILY', time: '06:30' }, ['30 6 * * *']],
    [{ type: 'DAILY', time: '00:00' }, ['0 0 * * *']],
    [{ type: 'TWICE_DAILY', times: ['18:00', '06:00'] }, ['0 6,18 * * *']],
    [{ type: 'TWICE_DAILY', times: ['06:15', '18:45'] }, ['15 6 * * *', '45 18 * * *']],
    [{ type: 'EVERY_N_HOURS', everyHours: 4, minute: 0 }, ['0 */4 * * *']],
    [{ type: 'EVERY_N_HOURS', everyHours: 1, minute: 15 }, ['15 */1 * * *']],
    [{ type: 'CUSTOM', cron: '  */2   * * * * ' }, ['*/2 * * * *']],
  ])('%j → %j', (config, expected) => {
    expect(toCronExpressions(config)).toEqual(expected);
  });
});

describe('validateCron', () => {
  it('accepts 5-field cron expressions', () => {
    for (const c of ['*/1 * * * *', '0 6,18 * * 1-5', '30 2 1 * *', '0 0 * * SUN']) {
      expect(validateCron(c), c).toEqual({ ok: true });
    }
  });

  it('rejects invalid or non-5-field expressions', () => {
    for (const c of ['', 'not a cron', '* * * *', '0 * * * * *', '61 * * * *', '0 25 * * *', '@daily']) {
      const r = validateCron(c);
      expect(r.ok, c).toBe(false);
    }
  });
});

describe('nextRunTimes', () => {
  it('computes daily runs in America/Guatemala (UTC−6, no DST)', () => {
    const runs = nextRunTimes(['0 6 * * *'], 'America/Guatemala', 3, FROM);
    expect(iso(runs)).toEqual([
      '2026-12-07T12:00:00.000Z',
      '2026-12-08T12:00:00.000Z',
      '2026-12-09T12:00:00.000Z',
    ]);
  });

  it('merges and sorts several cron expressions', () => {
    const runs = nextRunTimes(['15 6 * * *', '45 18 * * *'], 'America/Guatemala', 4, FROM);
    expect(iso(runs)).toEqual([
      '2026-12-07T12:15:00.000Z',
      '2026-12-08T00:45:00.000Z',
      '2026-12-08T12:15:00.000Z',
      '2026-12-09T00:45:00.000Z',
    ]);
  });

  it('deduplicates identical times', () => {
    const runs = nextRunTimes(['0 * * * *', '0 */2 * * *'], 'UTC', 3, FROM);
    expect(iso(runs)).toEqual([
      '2026-12-07T11:00:00.000Z',
      '2026-12-07T12:00:00.000Z',
      '2026-12-07T13:00:00.000Z',
    ]);
  });

  it('follows DST in the project timezone', () => {
    // New York switches to EDT on 2027-03-14: 06:00 local is 11:00Z before and 10:00Z after.
    const runs = nextRunTimes(['0 6 * * *'], 'America/New_York', 3, new Date('2027-03-12T12:00:00Z'));
    expect(iso(runs)).toEqual([
      '2027-03-13T11:00:00.000Z',
      '2027-03-14T10:00:00.000Z',
      '2027-03-15T10:00:00.000Z',
    ]);
  });

  it('returns nothing for manual schedules', () => {
    expect(nextRunTimes([], 'UTC', 5, FROM)).toEqual([]);
  });

  it('defaults to 5 runs from now', () => {
    expect(nextRunTimes(['*/1 * * * *'], 'UTC')).toHaveLength(5);
  });
});

describe('describeSchedule', () => {
  it('summarizes each option', () => {
    expect(describeSchedule({ type: 'MANUAL' }, 'UTC')).toBe('Manual only');
    expect(describeSchedule({ type: 'DAILY', time: '06:00' }, 'UTC')).toBe('Daily 06:00 UTC');
    expect(describeSchedule({ type: 'TWICE_DAILY', times: ['18:00', '06:00'] }, 'America/Guatemala')).toBe(
      'Twice daily 06:00, 18:00 America/Guatemala',
    );
    expect(describeSchedule({ type: 'EVERY_N_HOURS', everyHours: 4, minute: 5 }, 'UTC')).toBe(
      'Every 4 hours at :05 UTC',
    );
    expect(describeSchedule({ type: 'EVERY_N_HOURS', everyHours: 1, minute: 0 }, 'UTC')).toBe(
      'Every hour at :00 UTC',
    );
    expect(describeSchedule({ type: 'CUSTOM', cron: '*/2 * * * *' }, 'UTC')).toBe(
      'Custom cron "*/2 * * * *" UTC',
    );
  });
});

describe('isHighFrequency (Snowflake cost note)', () => {
  it('flags schedules running every 2 hours or more often', () => {
    expect(isHighFrequency({ type: 'EVERY_N_HOURS', everyHours: 1, minute: 0 })).toBe(true);
    expect(isHighFrequency({ type: 'EVERY_N_HOURS', everyHours: 2, minute: 0 })).toBe(true);
    expect(isHighFrequency({ type: 'EVERY_N_HOURS', everyHours: 3, minute: 0 })).toBe(false);
    expect(isHighFrequency({ type: 'CUSTOM', cron: '*/30 * * * *' })).toBe(true);
    expect(isHighFrequency({ type: 'CUSTOM', cron: '0 6 * * *' })).toBe(false);
    expect(isHighFrequency({ type: 'TWICE_DAILY', times: ['06:00', '18:00'] })).toBe(false);
    expect(isHighFrequency({ type: 'MANUAL' })).toBe(false);
  });
});

describe('scheduleConfigSchema', () => {
  it('accepts valid configs', () => {
    for (const c of [
      { type: 'MANUAL' },
      { type: 'DAILY', time: '23:59' },
      { type: 'TWICE_DAILY', times: ['06:00', '18:00'] },
      { type: 'EVERY_N_HOURS', everyHours: 12, minute: 59 },
      { type: 'CUSTOM', cron: '0 6 * * 1-5' },
    ]) {
      expect(scheduleConfigSchema.safeParse(c).success, JSON.stringify(c)).toBe(true);
    }
  });

  it('rejects invalid configs', () => {
    for (const c of [
      { type: 'DAILY', time: '24:00' },
      { type: 'DAILY', time: '6:00' },
      { type: 'TWICE_DAILY', times: ['06:00', '06:00'] },
      { type: 'TWICE_DAILY', times: ['06:00'] },
      { type: 'EVERY_N_HOURS', everyHours: 5, minute: 0 },
      { type: 'EVERY_N_HOURS', everyHours: 4, minute: 60 },
      { type: 'CUSTOM', cron: 'nope' },
      { type: 'WEEKLY' },
    ]) {
      expect(scheduleConfigSchema.safeParse(c).success, JSON.stringify(c)).toBe(false);
    }
  });
});
