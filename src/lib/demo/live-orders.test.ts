import { describe, expect, it } from 'vitest';
import { liveOrderRows, planLiveOrders, PROBLEM_SCENARIOS } from './live-orders';

const from = new Date('2026-12-03T06:00:00Z');
const to = new Date('2026-12-03T08:00:00Z');

describe('live demo orders', () => {
  it('spreads new orders inside the tick and puts the problems last, rotating through the scenarios', () => {
    const a = planLiveOrders({ firstNumber: 1001, count: 4, problems: 1, problemOffset: 0, from, to });
    expect(a.map((o) => o.key)).toEqual(['L1001', 'L1002', 'L1003', 'L1004']);
    expect(a.map((o) => o.scenario)).toEqual(['clean', 'clean', 'clean', PROBLEM_SCENARIOS[0]]);
    for (const o of a) {
      expect(o.createdAt.getTime()).toBeGreaterThan(from.getTime());
      expect(o.createdAt.getTime()).toBeLessThan(to.getTime());
      expect(o.createdAt.getUTCSeconds()).toBe(0);
    }
    const b = planLiveOrders({ firstNumber: 1005, count: 3, problems: 2, problemOffset: 1, from, to });
    expect(b.map((o) => o.scenario)).toEqual(['clean', PROBLEM_SCENARIOS[1], PROBLEM_SCENARIOS[2]]);
    expect(planLiveOrders({ firstNumber: 1, count: 2, problems: 9, problemOffset: 0, from, to, only: 'clean' }).map((o) => o.scenario)).toEqual(['clean', 'clean']);
  });

  it('a clean order has the same values in both systems, with later stages at later times', () => {
    const [o] = planLiveOrders({ firstNumber: 1001, count: 1, problems: 0, problemOffset: 0, from, to });
    const rows = liveOrderRows([o]);
    const src = Object.fromEntries(rows.source.map((t) => [t.table, t.rows]));
    const tgt = Object.fromEntries(rows.target.map((t) => [t.table, t.rows]));
    expect(src['flow_smartdrops.orders'][0].slice(0, 3)).toEqual(['L1001', 'AL1001', 'VL1001']);
    expect(src['flow_ascend.orders'][0].slice(2)).toEqual(tgt['flow_vertrax.orders'][0].slice(2));
    expect(src['flow_ascend.deliveries'][0].slice(1)).toEqual(tgt['flow_vertrax.deliveries'][0].slice(1));
    const hoursAfter = (d: unknown) => ((d as Date).getTime() - o.createdAt.getTime()) / 3_600_000;
    expect(hoursAfter(src['flow_ascend.dispatch_assignments'][0][1])).toBe(1);
    expect(hoursAfter(src['flow_ascend.completions'][0][1])).toBe(4.5);
  });

  it('each problem scenario changes only what it says', () => {
    const plan = (only: Parameters<typeof planLiveOrders>[0]['only']) => {
      const rows = liveOrderRows(planLiveOrders({ firstNumber: 2000, count: 1, problems: 0, problemOffset: 0, from, to, only }));
      return { src: Object.fromEntries(rows.source.map((t) => [t.table, t.rows])), tgt: Object.fromEntries(rows.target.map((t) => [t.table, t.rows])) };
    };
    const missing = plan('notInVertrax');
    expect(missing.src['flow_smartdrops.orders'][0][2]).toBeNull();
    expect(missing.tgt['flow_vertrax.orders']).toEqual([]);
    const totals = plan('totalsDiffer');
    expect(Number(totals.src['flow_ascend.deliveries'][0][3]) - Number(totals.tgt['flow_vertrax.deliveries'][0][3])).toBe(100);
    expect(plan('placeholderDriver').tgt['flow_vertrax.orders'][0][3]).toBe('UNKNOWN');
    const slow = plan('vertraxSlow');
    expect(((slow.tgt['flow_vertrax.dispatch_assignments'][0][1] as Date).getTime() - (slow.src['flow_ascend.dispatch_assignments'][0][1] as Date).getTime()) / 60_000).toBe(90);
  });
});
