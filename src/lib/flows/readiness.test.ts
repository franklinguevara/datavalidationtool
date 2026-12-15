import { describe, expect, it } from 'vitest';
import { DEFAULT_READINESS_YAML, evaluateReadiness, parseReadiness, readinessWarnings, type ReadinessConfig, type ReadinessOrder, type ReadinessTransition } from './readiness';

const T0 = Date.UTC(2026, 11, 1);
const at = (h: number) => new Date(T0 + h * 3_600_000);

function cfg(yaml: string): ReadinessConfig {
  const r = parseReadiness(yaml);
  if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
  return r.config;
}

describe('readiness criteria YAML (FH §6.2)', () => {
  it('parses the spec example and the default', () => {
    const c = cfg(`readiness:
  window_days: 7
  criteria:
    - broken_open: 0
    - extreme_open: 0
    - review_overdue: 0
    - completed_rate_pct: { gte: 98 }
  by: [region]
`);
    expect(c).toEqual({
      windowDays: 7,
      by: ['region'],
      criteria: [
        { id: 'broken_open', max: 0 },
        { id: 'extreme_open', max: 0 },
        { id: 'review_overdue', max: 0 },
        { id: 'completed_rate_pct', gte: 98 },
      ],
    });
    expect(cfg(DEFAULT_READINESS_YAML).criteria).toHaveLength(4);
    expect(cfg('readiness:\n  criteria:\n    - diverged_open: 2\n    - completed_rate_pct: 95\n  by: region\n')).toEqual({ windowDays: 7, by: ['region'], criteria: [{ id: 'diverged_open', max: 2 }, { id: 'completed_rate_pct', gte: 95 }] });
  });

  it('reports what is wrong, with the line', () => {
    const bad = parseReadiness('readiness:\n  window_days: 0\n  criteria:\n    - broken_open: -1\n    - unknown_thing: 3\n    - { broken_open: 0, extreme_open: 0 }\n    - completed_rate_pct: { gte: 120 }\n');
    expect(bad.ok).toBe(false);
    const msgs = bad.ok ? [] : bad.errors.map((e) => `${e.line ?? '?'}: ${e.message}`);
    expect(msgs).toEqual([
      '2: window_days must be a whole number from 1 to 90',
      '4: broken_open must be a whole number, 0 or more',
      '5: Unknown criterion "unknown_thing" (known: broken_open, diverged_open, delayed_open, extreme_open, review_overdue, completed_rate_pct)',
      '6: Each criterion names one measure, like "- broken_open: 0"',
      '7: completed_rate_pct needs { gte: n } with n from 0 to 100',
    ]);
    expect(parseReadiness('nope: 1').ok).toBe(false);
    expect(parseReadiness('readiness:\n  criteria: []\n').ok).toBe(false);
    expect(parseReadiness('readiness: [').ok).toBe(false);
  });

  it('warns when "by" names an attribute the flow does not have', () => {
    expect(readinessWarnings(cfg('readiness:\n  criteria: [ { broken_open: 0 } ]\n  by: [region, area]\n'), ['region', 'worked'])).toEqual(['"area" is not an attribute of the flow\'s key map, so every order is in "(not set)"']);
  });
});

describe('readiness evaluation, per group, at an injected clock', () => {
  const now = at(100); // 2026-12-05 04:00 UTC
  const order = (id: string, o: Partial<ReadinessOrder> = {}): ReadinessOrder => ({ id, flowKey: id, status: 'HEALTHY', tier: 'MATCH', startedAt: at(0), closedAt: null, attributes: { region: 'Alaska' }, triage: null, ...o });
  const tr = (instanceId: string, h: number, toStatus: string, toTier = 'MATCH'): ReadinessTransition => ({ instanceId, at: at(h), toStatus: toStatus as never, toTier: toTier as never });
  const config = cfg(`readiness:
  window_days: 7
  criteria:
    - broken_open: 0
    - extreme_open: 0
    - review_overdue: 0
    - completed_rate_pct: { gte: 75 }
  by: [region]
`);
  const orders = [
    order('A1', { status: 'COMPLETED', closedAt: at(20) }),
    order('A2', { status: 'COMPLETED', closedAt: at(30) }),
    order('A3', { status: 'BROKEN', tier: 'EXTREME', triage: { status: 'OPEN', dueAt: at(50) } }), // open, overdue
    order('P1', { attributes: { region: 'Puerto Rico' }, status: 'COMPLETED', closedAt: at(40) }),
    order('P2', { attributes: { region: 'Puerto Rico' }, status: 'BROKEN', tier: 'EXTREME', closedAt: at(72), triage: { status: 'RESOLVED', dueAt: at(60) } }),
    order('N1', { attributes: null, status: 'CANCELLED', closedAt: at(10) }),
  ];
  const transitions = [
    tr('A1', 1, 'HEALTHY'), tr('A1', 20, 'COMPLETED'),
    tr('A2', 1, 'HEALTHY'), tr('A2', 30, 'COMPLETED'),
    tr('A3', 1, 'HEALTHY'), tr('A3', 26, 'BROKEN', 'EXTREME'),
    tr('P1', 1, 'HEALTHY'), tr('P1', 40, 'COMPLETED'),
    tr('P2', 1, 'HEALTHY'), tr('P2', 72, 'BROKEN', 'EXTREME'),
    tr('N1', 1, 'HEALTHY'), tr('N1', 10, 'CANCELLED'),
  ];
  const r = evaluateReadiness({ config, orders, transitions, now, timezone: 'UTC' });
  const group = (label: string) => r.groups.find((g) => g.label === label)!;
  const crit = (label: string, id: string) => group(label).criteria.find((c) => c.id === id)!;

  it('one group for all orders, then one per value; orders without the attribute are "(not set)"', () => {
    expect(r.groups.map((g) => [g.label, g.orders])).toEqual([
      ['All orders', 6],
      ['(not set)', 1],
      ['Alaska', 3],
      ['Puerto Rico', 2],
    ]);
    expect(r.windowStart).toEqual(at(100 - 7 * 24));
  });

  it('values, limits, pass/fail and blocking orders', () => {
    expect(crit('Alaska', 'broken_open')).toMatchObject({ value: 1, pass: false, blocking: [{ id: 'A3', flowKey: 'A3' }], blockingCount: 1 });
    expect(crit('Alaska', 'review_overdue')).toMatchObject({ value: 1, pass: false });
    expect(crit('Alaska', 'completed_rate_pct')).toMatchObject({ value: 100, pass: true }); // A1, A2 ended, both completed
    expect(crit('Puerto Rico', 'broken_open')).toMatchObject({ value: 0, pass: true }); // P2 is closed
    expect(crit('Puerto Rico', 'review_overdue')).toMatchObject({ value: 0, pass: true }); // resolved
    expect(crit('Puerto Rico', 'completed_rate_pct')).toMatchObject({ value: 50, pass: false, blocking: [{ id: 'P2', flowKey: 'P2' }] });
    expect(crit('All orders', 'completed_rate_pct')).toMatchObject({ value: 80, pass: true }); // 4 of 5 ended (N1 cancelled counts)
    expect(group('Alaska').pass).toBe(false);
    expect(group('(not set)').pass).toBe(true);
    expect(r.pass).toBe(false);
  });

  it('no ended orders in the window is no evidence: the rate does not pass', () => {
    const only = evaluateReadiness({ config, orders: [order('X')], transitions: [tr('X', 1, 'HEALTHY')], now, timezone: 'UTC' });
    expect(only.groups[0]!.criteria.find((c) => c.id === 'completed_rate_pct')).toMatchObject({ value: null, pass: false });
  });

  it('a daily trend from the transitions, by the engine clock; overdue triage has no history', () => {
    const broken = crit('All orders', 'broken_open').trend;
    expect(broken).toHaveLength(8);
    expect(broken.slice(0, 5)).toEqual([
      { day: '2026-11-28', value: 0 },
      { day: '2026-11-29', value: 0 },
      { day: '2026-11-30', value: 0 },
      { day: '2026-12-01', value: 0 }, // A3 healthy until 26h
      { day: '2026-12-02', value: 1 }, // A3 broken at 26h
    ]);
    expect(broken[7]).toEqual({ day: '2026-12-05', value: 1 }); // P2 closed broken at 72h: not open
    expect(crit('All orders', 'completed_rate_pct').trend[4]).toEqual({ day: '2026-12-02', value: 100 }); // N1, A1 ended by then
    expect(crit('All orders', 'review_overdue').trend.every((d) => d.value === null)).toBe(true);
  });

  it('is deterministic for the same input', () => {
    expect(evaluateReadiness({ config, orders, transitions, now, timezone: 'UTC' })).toEqual(r);
  });
});
