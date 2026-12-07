import { CronExpressionParser } from 'cron-parser';

/** UI schedule options (SPEC §7.1). Times are HH:mm in the project timezone. */
export type ScheduleConfig =
  | { type: 'MANUAL' }
  | { type: 'DAILY'; time: string }
  | { type: 'TWICE_DAILY'; times: [string, string] }
  | { type: 'EVERY_N_HOURS'; everyHours: EveryNHours; minute: number }
  | { type: 'CUSTOM'; cron: string };

export const EVERY_N_HOURS_OPTIONS = [1, 2, 3, 4, 6, 8, 12] as const;
export type EveryNHours = (typeof EVERY_N_HOURS_OPTIONS)[number];

const hm = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return { h, m };
};

const normalizeCron = (cron: string) => cron.trim().split(/\s+/).join(' ');

/** UI config → stored cron expressions (5-field). MANUAL → []. */
export function toCronExpressions(config: ScheduleConfig): string[] {
  switch (config.type) {
    case 'MANUAL':
      return [];
    case 'DAILY': {
      const { h, m } = hm(config.time);
      return [`${m} ${h} * * *`];
    }
    case 'TWICE_DAILY': {
      const [a, b] = config.times.map(hm).sort((x, y) => x.h * 60 + x.m - (y.h * 60 + y.m));
      if (a.m === b.m) return [`${a.m} ${a.h},${b.h} * * *`];
      return [`${a.m} ${a.h} * * *`, `${b.m} ${b.h} * * *`];
    }
    case 'EVERY_N_HOURS':
      return [`${config.minute} */${config.everyHours} * * *`];
    case 'CUSTOM':
      return [normalizeCron(config.cron)];
  }
}

/** Validates a 5-field cron expression with cron-parser (the library pg-boss uses). */
export function validateCron(cron: string): { ok: true } | { ok: false; error: string } {
  const expr = normalizeCron(cron);
  if (expr.split(' ').length !== 5) {
    return {
      ok: false,
      error: 'Cron expression must have 5 fields: minute hour day-of-month month day-of-week',
    };
  }
  try {
    CronExpressionParser.parse(expr, { tz: 'UTC' });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Invalid cron expression: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Next `count` run times across all expressions (merged, sorted, de-duplicated), evaluated in `timezone`. */
export function nextRunTimes(crons: string[], timezone: string, count = 5, from: Date = new Date()): Date[] {
  const times = new Set<number>();
  for (const cron of crons) {
    const it = CronExpressionParser.parse(cron, { currentDate: from, tz: timezone });
    for (let i = 0; i < count; i++) times.add(it.next().toDate().getTime());
  }
  return [...times]
    .sort((a, b) => a - b)
    .slice(0, count)
    .map((t) => new Date(t));
}

/** Short human summary, e.g. "Twice daily 06:00, 18:00 America/Guatemala". */
export function describeSchedule(config: ScheduleConfig, timezone: string): string {
  switch (config.type) {
    case 'MANUAL':
      return 'Manual only';
    case 'DAILY':
      return `Daily ${config.time} ${timezone}`;
    case 'TWICE_DAILY':
      return `Twice daily ${[...config.times].sort().join(', ')} ${timezone}`;
    case 'EVERY_N_HOURS': {
      const every = config.everyHours === 1 ? 'Every hour' : `Every ${config.everyHours} hours`;
      return `${every} at :${String(config.minute).padStart(2, '0')} ${timezone}`;
    }
    case 'CUSTOM':
      return `Custom cron "${normalizeCron(config.cron)}" ${timezone}`;
  }
}

/** Runs every 2 hours or more often → amber Snowflake cost note (SPEC §6.5). */
export function isHighFrequency(config: ScheduleConfig): boolean {
  if (config.type === 'EVERY_N_HOURS') return config.everyHours <= 2;
  if (config.type !== 'CUSTOM' || !validateCron(config.cron).ok) return false;
  // Smallest gap between consecutive runs over the next day's worth of runs.
  const runs = nextRunTimes([normalizeCron(config.cron)], 'UTC', 26, new Date('2026-01-05T00:00:00Z'));
  for (let i = 1; i < runs.length; i++) {
    if (runs[i].getTime() - runs[i - 1].getTime() <= 2 * 3_600_000) return true;
  }
  return false;
}
