import { describe, expect, it } from 'vitest';
import { customWindowProblem, monitorWindow, type MonitorWindowSettings } from './index';

const iso = (d: Date | undefined) => d?.toISOString();
const hourly = (over: Partial<MonitorWindowSettings> = {}): MonitorWindowSettings => ({
  windowMode: 'PREVIOUS_INTERVAL',
  windowConfig: null,
  scheduleType: 'EVERY_N_HOURS',
  cronExpressions: ['0 * * * *'],
  timezone: 'UTC',
  ...over,
});

describe('monitorWindow (MR §2.4)', () => {
  it('NONE has no window', () => {
    expect(monitorWindow(hourly({ windowMode: 'NONE' }), new Date('2026-03-01T10:00:00Z'))).toBeNull();
  });

  it('PREVIOUS_INTERVAL, hourly at 10:00 → 09:00–10:00', () => {
    const w = monitorWindow(hourly(), new Date('2026-03-01T10:00:05Z'));
    expect([iso(w?.start), iso(w?.end)]).toEqual(['2026-03-01T09:00:00.000Z', '2026-03-01T10:00:00.000Z']);
  });

  it('PREVIOUS_INTERVAL with lag 30 at 10:00 → 08:30–09:30', () => {
    const w = monitorWindow(hourly({ windowConfig: { lagMinutes: 30 } }), new Date('2026-03-01T10:00:00Z'));
    expect([iso(w?.start), iso(w?.end)]).toEqual(['2026-03-01T08:30:00.000Z', '2026-03-01T09:30:00.000Z']);
  });

  it('PREVIOUS_INTERVAL, daily → previous calendar day in the monitor zone', () => {
    const w = monitorWindow(
      hourly({ scheduleType: 'DAILY', cronExpressions: ['30 23 * * *'], timezone: 'America/Anchorage' }),
      new Date('2026-06-11T07:31:00Z'), // 23:31 on 10 Jun in Anchorage (AKDT, -08:00)
    );
    expect([iso(w?.start), iso(w?.end)]).toEqual(['2026-06-09T08:00:00.000Z', '2026-06-10T08:00:00.000Z']);
  });

  it('PREVIOUS_INTERVAL without a schedule (manual) has no window', () => {
    expect(monitorWindow(hourly({ scheduleType: 'MANUAL', cronExpressions: [] }), new Date('2026-03-01T10:00:00Z'))).toBeNull();
  });

  it('ROLLING: last N minutes ending at run time', () => {
    const w = monitorWindow(hourly({ windowMode: 'ROLLING', windowConfig: { rollingMinutes: 180 } }), new Date('2026-03-01T10:17:00Z'));
    expect([iso(w?.start), iso(w?.end)]).toEqual(['2026-03-01T07:17:00.000Z', '2026-03-01T10:17:00.000Z']);
  });

  it('ROLLING with lag shifts both ends back', () => {
    const w = monitorWindow(
      hourly({ windowMode: 'ROLLING', windowConfig: { rollingMinutes: 60, lagMinutes: 15 }, scheduleType: 'MANUAL', cronExpressions: [] }),
      new Date('2026-03-01T10:00:00Z'),
    );
    expect([iso(w?.start), iso(w?.end)]).toEqual(['2026-03-01T08:45:00.000Z', '2026-03-01T09:45:00.000Z']);
  });

  it('ROLLING drops milliseconds so reruns at the same second bind the same values', () => {
    const w = monitorWindow(hourly({ windowMode: 'ROLLING', windowConfig: { rollingMinutes: 60 } }), new Date('2026-03-01T10:00:00.789Z'));
    expect(iso(w?.end)).toBe('2026-03-01T10:00:00.000Z');
  });

  it('ROLLING without rollingMinutes is a configuration error', () => {
    expect(() => monitorWindow(hourly({ windowMode: 'ROLLING', windowConfig: {} }), new Date())).toThrow(/rollingMinutes/);
  });

  describe('DST', () => {
    it('America/Los_Angeles spring forward: daily window is 23 hours', () => {
      const w = monitorWindow(
        hourly({ scheduleType: 'DAILY', cronExpressions: ['0 6 * * *'], timezone: 'America/Los_Angeles' }),
        new Date('2026-03-09T13:00:00Z'), // 06:00 PDT on 9 Mar; 8 Mar is the change day
      );
      expect([iso(w?.start), iso(w?.end)]).toEqual(['2026-03-08T08:00:00.000Z', '2026-03-09T07:00:00.000Z']);
      expect(w!.end.getTime() - w!.start.getTime()).toBe(23 * 3600_000);
    });

    it('America/Anchorage fall back: daily window is 25 hours', () => {
      const w = monitorWindow(
        hourly({ scheduleType: 'DAILY', cronExpressions: ['0 1 * * *'], timezone: 'America/Anchorage' }),
        new Date('2026-11-02T10:00:00Z'), // 01:00 AKST on 2 Nov; 1 Nov is the change day
      );
      expect(w!.end.getTime() - w!.start.getTime()).toBe(25 * 3600_000);
    });

    it('America/Los_Angeles hourly across the fall-back hour stays one hour', () => {
      // 01:00 PST (second 01:00) on 1 Nov 2026 = 09:00Z; the previous fire is 01:00 PDT = 08:00Z.
      const w = monitorWindow(hourly({ timezone: 'America/Los_Angeles' }), new Date('2026-11-01T09:00:00Z'));
      expect(w!.end.getTime() - w!.start.getTime()).toBe(3600_000);
    });

    it('Australia/Darwin (no DST, +09:30): daily window is the local day', () => {
      const w = monitorWindow(
        hourly({ scheduleType: 'DAILY', cronExpressions: ['0 2 * * *'], timezone: 'Australia/Darwin' }),
        new Date('2026-04-05T16:30:00Z'), // 02:00 on 6 Apr in Darwin
      );
      expect([iso(w?.start), iso(w?.end)]).toEqual(['2026-04-04T14:30:00.000Z', '2026-04-05T14:30:00.000Z']);
    });
  });
});

describe('customWindowProblem (MR §2.4 rerun a range)', () => {
  const now = new Date('2026-03-01T10:00:00Z');
  it('accepts a past range', () => {
    expect(customWindowProblem({ start: new Date('2026-02-01T00:00:00Z'), end: new Date('2026-02-02T00:00:00Z') }, now)).toBeNull();
  });
  it('rejects end before or equal to start', () => {
    expect(customWindowProblem({ start: new Date('2026-02-02T00:00:00Z'), end: new Date('2026-02-02T00:00:00Z') }, now)).toMatch(/after/);
  });
  it('rejects a start in the future', () => {
    expect(customWindowProblem({ start: new Date('2026-03-02T00:00:00Z'), end: new Date('2026-03-03T00:00:00Z') }, now)).toMatch(/future/);
  });
  it('rejects ranges longer than 366 days', () => {
    expect(customWindowProblem({ start: new Date('2024-01-01T00:00:00Z'), end: new Date('2025-06-01T00:00:00Z') }, now)).toMatch(/366/);
  });
});
