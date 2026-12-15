import { describe, expect, it } from 'vitest';
import { funnelOf, isoDay, trendByDay } from './board';
import type { FlowStage } from './types';

const stage = (id: string, side: FlowStage['side'] = 'both', enabled = true): Pick<FlowStage, 'id' | 'label' | 'side' | 'enabled'> & FlowStage =>
  ({ id, label: id.toUpperCase(), side, enabled }) as FlowStage;

describe('funnelOf', () => {
  const flow = { stages: [stage('created'), stage('in_ve', 'target_only'), stage('inventory', 'both', false), stage('delivered')] };
  it('keeps the flow order, skips disabled stages and sums monitors', () => {
    const f = funnelOf(flow, [
      { stageId: 'created', system: 'source', done: 3, pending: 0, missing: 0, waiting: 0, na: 0 },
      { stageId: 'created', system: 'source', done: 2, pending: 1, missing: 0, waiting: 0, na: 0 },
      { stageId: 'created', system: 'target', done: 4, pending: 0, missing: 1, waiting: 0, na: 0 },
      { stageId: 'in_ve', system: 'target', done: 4, pending: 0, missing: 1, waiting: 0, na: 0 },
    ]);
    expect(f.map((s) => s.stageId)).toEqual(['created', 'in_ve', 'delivered']);
    expect(f[0]!.source).toEqual({ done: 5, pending: 1, missing: 0, waiting: 0, na: 0 });
    expect(f[0]!.target!.missing).toBe(1);
    expect(f[1]!.source).toBeNull();
    expect(f[2]!.source).toEqual({ done: 0, pending: 0, missing: 0, waiting: 0, na: 0 });
  });
});

describe('trendByDay', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  it('takes the last run of each monitor per day and sums monitors', () => {
    const t = trendByDay(
      [
        { monitorId: 'a', evaluatedAt: new Date('2026-12-15T01:00:00Z'), byStatus: { HEALTHY: 9 } },
        { monitorId: 'a', evaluatedAt: new Date('2026-12-15T11:00:00Z'), byStatus: { HEALTHY: 5, BROKEN: 1 } },
        { monitorId: 'b', evaluatedAt: new Date('2026-12-15T10:00:00Z'), byStatus: { HEALTHY: 2 } },
        { monitorId: 'a', evaluatedAt: new Date('2026-12-14T23:00:00Z'), byStatus: { DELAYED: 3 } },
        { monitorId: 'a', evaluatedAt: new Date('2026-10-01T00:00:00Z'), byStatus: { DELAYED: 99 } },
      ],
      now,
      'UTC',
      3,
    );
    expect(t.map((d) => d.day)).toEqual(['2026-12-13', '2026-12-14', '2026-12-15']);
    expect(t[0]!.hasData).toBe(false);
    expect(t[1]!.counts.DELAYED).toBe(3);
    expect(t[2]!.counts.HEALTHY).toBe(7);
    expect(t[2]!.counts.BROKEN).toBe(1);
  });

  it('groups by the calendar day of the project time zone', () => {
    // 03:00 UTC is still the previous day in Chicago.
    const t = trendByDay([{ monitorId: 'a', evaluatedAt: new Date('2026-12-15T03:00:00Z'), byStatus: { HEALTHY: 1 } }], now, 'America/Chicago', 2);
    expect(t.find((d) => d.day === '2026-12-14')!.counts.HEALTHY).toBe(1);
    expect(isoDay(new Date('2026-12-15T03:00:00Z'), 'America/Chicago')).toBe('2026-12-14');
  });
});
