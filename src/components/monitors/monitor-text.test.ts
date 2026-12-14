import { describe, expect, it } from 'vitest';
import { monitorInputSchema } from '@/lib/validation/monitor';
import { byBoardOrder, freshnessState, minutesText, monitorToInput, scheduleText, stepOfPath, triggerText, windowText } from './monitor-text';

describe('minutesText', () => {
  it('reads minutes, hours and days', () => {
    expect(minutesText(45)).toBe('45 min');
    expect(minutesText(60)).toBe('1 h');
    expect(minutesText(90)).toBe('1 h 30 min');
    expect(minutesText(1440)).toBe('1 day');
    expect(minutesText(2880)).toBe('2 days');
  });
});

describe('windowText', () => {
  it('describes each mode, with lag', () => {
    expect(windowText({ windowMode: 'NONE', windowConfig: null })).toBeNull();
    expect(windowText({ windowMode: 'ROLLING', windowConfig: { rollingMinutes: 60 } })).toBe('window: last hour');
    expect(windowText({ windowMode: 'ROLLING', windowConfig: { rollingMinutes: 90, lagMinutes: 30 } })).toBe('window: last 1 h 30 min, 30 min lag');
    expect(windowText({ windowMode: 'PREVIOUS_INTERVAL', windowConfig: { lagMinutes: 0 } })).toBe('window: previous interval');
    expect(windowText({ windowMode: 'PREVIOUS_INTERVAL', windowConfig: null })).toBe('window: previous interval');
  });
});

describe('triggerText', () => {
  const base = { windowMode: 'NONE', windowConfig: null, timezone: 'America/Chicago', upstream: [] };
  it('shows the schedule without the zone, and the window', () => {
    expect(scheduleText({ type: 'DAILY', time: '23:30' }, 'America/Chicago')).toBe('Daily 23:30');
    expect(triggerText({ ...base, scheduleConfig: { type: 'EVERY_N_HOURS', everyHours: 1, minute: 5 }, windowMode: 'PREVIOUS_INTERVAL' })).toBe('Every hour at :05 · window: previous interval');
  });
  it('reads chained monitors as "After …"', () => {
    expect(triggerText({ ...base, scheduleConfig: { type: 'MANUAL' }, upstream: [{ name: 'Orders (hourly)', condition: 'ON_COMPLETION' }] })).toBe('After Orders (hourly)');
    expect(triggerText({ ...base, scheduleConfig: { type: 'DAILY', time: '06:00' }, upstream: [{ name: 'Orders', condition: 'ON_SUCCESS' }] })).toBe('Daily 06:00 · after Orders succeeds');
  });
  it('reads a manual monitor as manual', () => {
    expect(triggerText({ ...base, scheduleConfig: null })).toBe('Manual only');
  });
});

describe('byBoardOrder', () => {
  it('puts Failed, Needs review, Not ready first, then the soonest next run, then name', () => {
    const rows = [
      { name: 'b', lastStatus: 'PASSED', nextRun: '2026-12-15T10:00:00Z' },
      { name: 'a', lastStatus: 'PASSED', nextRun: null },
      { name: 'c', lastStatus: 'NOT_READY', nextRun: null },
      { name: 'd', lastStatus: 'NEEDS_REVIEW', nextRun: null },
      { name: 'e', lastStatus: 'FAILED', nextRun: null },
      { name: 'f', lastStatus: null, nextRun: '2026-12-15T09:00:00Z' },
    ];
    expect([...rows].sort(byBoardOrder).map((r) => r.name)).toEqual(['e', 'd', 'c', 'f', 'b', 'a']);
  });
});

describe('freshnessState', () => {
  it('follows the last run', () => {
    expect(freshnessState(false, null)).toBeNull();
    expect(freshnessState(true, null)).toBe('configured');
    expect(freshnessState(true, { status: 'RUNNING', statusReason: 'Waiting for data (attempt 2)' })).toBe('waiting');
    expect(freshnessState(true, { status: 'NOT_READY', statusReason: null })).toBe('notReady');
    expect(freshnessState(true, { status: 'PASSED', statusReason: null })).toBe('ready');
  });
});

describe('monitorToInput', () => {
  const stored = {
    name: 'Orders (hourly)',
    description: null,
    enabled: true,
    checkSelection: ['orders_count'],
    scheduleConfig: { type: 'EVERY_N_HOURS', everyHours: 1, minute: 5 },
    timezone: 'America/Chicago',
    windowMode: 'ROLLING',
    windowConfig: { rollingMinutes: 60, lagMinutes: 10 },
    keepMatchedKeys: true,
    freshnessConfig: { sourceSql: null, targetSql: 'SELECT 1', retryEveryMinutes: 5, maxWaitMinutes: 60 },
    sourceConnection: { id: 's' },
    targetConnection: { id: 't' },
    querySet: { id: 'q' },
    ruleSet: null,
    upstream: [{ condition: 'ON_COMPLETION', upstream: { id: 'u' } }],
  };
  it('maps a stored monitor to a body the API accepts', () => {
    const input = monitorToInput(stored);
    expect(input).toMatchObject({
      checkSelection: ['orders_count'],
      ruleSetId: null,
      window: { mode: 'ROLLING', rollingMinutes: 60, lagMinutes: 10 },
      freshness: { targetSql: 'SELECT 1', retryEveryMinutes: 5 },
      upstream: [{ monitorId: 'u', condition: 'ON_COMPLETION' }],
    });
    expect(monitorInputSchema.safeParse(input).success).toBe(true);
  });
  it('defaults ALL, no window and no freshness', () => {
    const input = monitorToInput({ ...stored, checkSelection: 'ALL', windowMode: 'NONE', windowConfig: null, freshnessConfig: null, upstream: [] });
    expect(input).toMatchObject({ checkSelection: 'ALL', window: { mode: 'NONE' }, freshness: null, upstream: [] });
    expect(monitorInputSchema.safeParse(input).success).toBe(true);
  });
});

describe('stepOfPath', () => {
  it('maps issue paths to wizard steps', () => {
    expect(stepOfPath('name')).toBe(0);
    expect(stepOfPath('targetConnectionId')).toBe(1);
    expect(stepOfPath('checkSelection')).toBe(2);
    expect(stepOfPath('ruleSetId')).toBe(3);
    expect(stepOfPath('freshness.sourceSql')).toBe(4);
    expect(stepOfPath('window')).toBe(4);
  });
});
