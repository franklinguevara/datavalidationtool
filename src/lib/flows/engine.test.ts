import { describe, expect, it } from 'vitest';
import { attributeMatches, evaluateFlow, formatDuration, problemSignature, statusOf, type FlowInput, type InstanceResult, type KeyMapRow, type PriorInstance, type Problem, type StageRow } from './engine';
import { conditionHolds, evaluateHealth, totalsDiffer, worstTier, type StageFacts } from './health';
import { parseFlow } from './parse';
import type { FlowDefinition } from './types';

const RULES = `
health_rules:
  - name: Not created in Vertrax
    when: { stage: in_v, target: missing, overdue: true }
    tier: extreme
  - name: Stage missing in Vertrax
    when: { source: done, target: missing, overdue: true }
    tier: extreme
  - name: Stage missing in Ascend
    when: { source: missing, target: done, overdue: true }
    tier: review
  - name: Ended differently
    when: { ending_differs: true }
    tier: extreme
  - name: Stages out of order
    when: { out_of_order: true }
    tier: extreme
  - name: Delivery count differs
    when: { stage: delivered, count_differs: true }
    tier: review
  - name: Delivered totals differ
    when: { stage: delivered, totals_differ: { within_abs: 0 } }
    tier: extreme
  - name: Vertrax slow
    when: { target_lag_minutes_gte: 60 }
    tier: review
  - name: Stage values differ
    use_rule_set: true
`;

const YAML = (rules = RULES) => `
version: 1
flow: order
label: Order
entity: order
track_for: 72h
systems: { source: Ascend, target: Vertrax }
key_map: { connection: bridge, check: km, key: k, source_id: a_id, target_id: v_id, started_at: created_at, attributes: [worked] }
stages:
  - { id: created, label: Created, check: orders, time: created_at, compare: true }
  - { id: in_v, label: In Vertrax, side: target_only, from_key_map: target_id, after: created, within: 45m }
  - { id: dispatched, label: Dispatched, check: disp, time: at, after: created, within: 24h, repeatable: true }
  - { id: delivered, label: Delivered, check: del, time: at, after: dispatched, within: 48h, cardinality: many, line_key: ticket, totals: [net] }
  - { id: completed, label: Completed, check: comp, time: at, after: delivered, within: 2h }
  - { id: invoiced, label: Invoiced, check: inv, time: at, after: completed, within: 24h, applies_to: { worked: true } }
  - { id: moved, label: Moved, check: mv, time: at, after: delivered, within: 2h, enabled: false }
endings:
  complete: { when_stage_done: completed }
  cancelled: { check: canc, time: at, from_any_stage: true }
corrections: { check: corr, time: at, reopens_for: 7d }
${rules}`;

function flowOf(yaml: string): FlowDefinition {
  const r = parseFlow(yaml);
  if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
  return r.flow;
}
const FLOW = flowOf(YAML());
const NO_RULES = flowOf(YAML(''));

const T0 = Date.UTC(2026, 11, 1, 0, 0);
const at = (hours: number) => new Date(T0 + hours * 3_600_000);
const km = (over: Partial<KeyMapRow> = {}): KeyMapRow => ({ key: 'K1', sourceId: 'A1', targetId: 'V1', startedAt: at(0), attributes: { worked: false }, ...over });
const row = (system: 'source' | 'target', stageId: string, hours: number | null, over: Partial<StageRow> = {}): StageRow => ({
  system,
  stageId,
  id: system === 'source' ? 'A1' : 'V1',
  time: hours === null ? null : at(hours),
  ...over,
});
const both = (stageId: string, hours: number, over: Partial<StageRow> = {}) => [row('source', stageId, hours, over), row('target', stageId, hours, over)];

function run(input: Partial<FlowInput> & { now: Date }): InstanceResult {
  const out = evaluateFlow({ flow: FLOW, keyMap: [km()], rows: [], ...input });
  expect(out.instances).toHaveLength(1);
  return out.instances[0]!;
}
const ev = (r: InstanceResult, stageId: string, system: 'source' | 'target') => r.events.find((e) => e.stageId === stageId && e.system === system)!;
const happyRows = (): StageRow[] => [
  ...both('created', 0),
  ...both('dispatched', 1),
  ...both('delivered', 5, { lineKey: 'T1', totals: { net: '100.50' } }),
  ...both('completed', 6),
];
/** What the caller would store from a result, to feed the next run. */
function priorOf(r: InstanceResult): PriorInstance {
  return {
    flowKey: r.flowKey,
    sourceId: r.sourceId,
    targetId: r.targetId,
    attributes: r.attributes,
    startedAt: r.startedAt,
    status: r.status,
    tier: r.tier,
    endingSource: r.endingSource,
    endingTarget: r.endingTarget,
    closedAt: r.closedAt,
    reopenedAt: r.reopenedAt,
    stages: r.events.map((e) => ({ stageId: e.stageId, system: e.system, state: e.state, firstAt: e.firstAt, latestAt: e.latestAt, occurrences: e.occurrences, totals: e.totals })),
  };
}

describe('key mapping', () => {
  it('maps each system’s own id to the flow key and reports unmapped rows as Review', () => {
    const out = evaluateFlow({
      flow: FLOW,
      now: at(0.5),
      keyMap: [km()],
      rows: [...both('created', 0), row('target', 'created', 0, { id: 'V-UNKNOWN' })],
    });
    expect(ev(out.instances[0]!, 'created', 'source').state).toBe('DONE');
    expect(ev(out.instances[0]!, 'created', 'target').state).toBe('DONE');
    expect(out.unmapped).toEqual([{ system: 'target', stageId: 'created', id: 'V-UNKNOWN', tier: 'REVIEW', rule: null }]);
  });

  it('an unmapped rule can set the tier, or make unmapped rows Expected', () => {
    const extreme = flowOf(YAML('health_rules:\n  - name: Orphans\n    when: { unmapped: true }\n    tier: extreme\n'));
    const expected = flowOf(YAML('health_rules:\n  - name: Orphans\n    when: { unmapped: true }\n    tier: expected\n'));
    const rows = [row('source', 'created', 0, { id: 'A-X' })];
    expect(evaluateFlow({ flow: extreme, now: at(1), keyMap: [], rows }).unmapped[0]).toMatchObject({ tier: 'EXTREME', rule: 'Orphans' });
    expect(evaluateFlow({ flow: expected, now: at(1), keyMap: [], rows }).unmapped[0]).toMatchObject({ tier: null, rule: 'Orphans' });
  });

  it('keeps ids and attributes from earlier runs when the key map row lacks them; evaluates open instances not in the key map', () => {
    const first = run({ now: at(0.5), rows: both('created', 0) });
    const second = evaluateFlow({ flow: FLOW, now: at(30), keyMap: [], rows: [], prior: [priorOf(first)] });
    expect(second.instances[0]).toMatchObject({ flowKey: 'K1', sourceId: 'A1', targetId: 'V1', isNew: false });
    expect(ev(second.instances[0]!, 'dispatched', 'source')).toMatchObject({ state: 'MISSING', overdue: true });
    const third = evaluateFlow({ flow: FLOW, now: at(1), keyMap: [km({ targetId: null, attributes: undefined })], rows: [], prior: [priorOf(first)] });
    expect(third.instances[0]).toMatchObject({ targetId: 'V1', attributes: { worked: false } });
  });
});

describe('stage state per system at an injected clock', () => {
  it('pending, waiting, n/a and from_key_map', () => {
    const r = run({ now: at(0.25), keyMap: [km({ targetId: null })], rows: both('created', 0) });
    expect(ev(r, 'in_v', 'target')).toMatchObject({ state: 'PENDING', dueAt: at(0.75) });
    expect(ev(r, 'in_v', 'source').state).toBe('NA'); // target_only
    expect(ev(r, 'dispatched', 'source')).toMatchObject({ state: 'PENDING', dueAt: at(24) });
    expect(ev(r, 'delivered', 'source').state).toBe('WAITING');
    expect(ev(r, 'moved', 'source').state).toBe('NA'); // disabled
    expect(ev(r, 'invoiced', 'source').state).toBe('NA'); // applies_to worked: true
    expect(r).toMatchObject({ status: 'HEALTHY', tier: 'MATCH', problems: [] });
  });

  it('missing once overdue: "Not created in Vertrax" is Extreme and Broken, at fault: target', () => {
    const r = run({ now: at(1), keyMap: [km({ targetId: null })], rows: [row('source', 'created', 0)] });
    expect(ev(r, 'in_v', 'target')).toMatchObject({ state: 'MISSING', overdue: true });
    expect(r.problems).toEqual([
      { stageId: 'in_v', system: 'target', rule: 'Not created in Vertrax', facet: 'missing', tier: 'EXTREME', kind: 'progression', detail: 'Missing in Vertrax' },
    ]);
    expect(ev(r, 'in_v', 'target').problems).toHaveLength(1);
    expect(r).toMatchObject({ status: 'BROKEN', tier: 'EXTREME' });
  });

  it('a one-side stage counts its predecessor from either system (D-138)', () => {
    // Vertrax has no order row yet, but Ascend's creation starts the 45m limit for "created in Vertrax".
    const r = run({ now: at(0.5), keyMap: [km({ targetId: null })], rows: [row('source', 'created', 0)] });
    expect(ev(r, 'in_v', 'target')).toMatchObject({ state: 'PENDING', dueAt: at(0.75) });
    expect(ev(r, 'created', 'target').state).toBe('PENDING'); // no time limit on the first stage
  });

  it('from_key_map: done when the field is present, first seen time kept across runs', () => {
    const first = run({ now: at(0.2), rows: both('created', 0) });
    expect(ev(first, 'in_v', 'target')).toMatchObject({ state: 'DONE', firstAt: at(0.2), occurrences: 1 });
    const second = run({ now: at(0.4), rows: both('created', 0), prior: [priorOf(first)] });
    expect(ev(second, 'in_v', 'target').firstAt).toEqual(at(0.2));
    expect(run({ now: at(0.2), keyMap: [km({ targetId: '' })], rows: both('created', 0) }).events.find((e) => e.stageId === 'in_v' && e.system === 'target')!.state).toBe('PENDING');
  });

  it('a stage done in an earlier run stays done when its rows leave the look-back window', () => {
    const first = run({ now: at(2), rows: [...both('created', 0), ...both('dispatched', 1)] });
    const second = run({ now: at(3), rows: [], prior: [priorOf(first)] });
    expect(ev(second, 'dispatched', 'target')).toMatchObject({ state: 'DONE', firstAt: at(1) });
    expect(ev(second, 'created', 'source')).toMatchObject({ state: 'DONE', firstAt: at(0) });
  });

  it('a row without a time takes the earlier time, else the run time', () => {
    const r = run({ now: at(2), rows: [...both('created', 0), row('source', 'dispatched', null)] });
    expect(ev(r, 'dispatched', 'source').firstAt).toEqual(at(2));
  });

  it('out of order: done before its predecessor in that system → Extreme', () => {
    const r = run({ now: at(2), rows: [row('source', 'created', 0), row('target', 'dispatched', 1), row('source', 'dispatched', 1)] });
    expect(ev(r, 'dispatched', 'target')).toMatchObject({ state: 'DONE', outOfOrder: true });
    expect(r.problems.find((p) => p.facet === 'outOfOrder')).toMatchObject({ stageId: 'dispatched', system: 'target', rule: 'Stages out of order', tier: 'EXTREME' });
    expect(r.status).toBe('BROKEN');
    // Done earlier than the predecessor's time also counts.
    const early = run({ now: at(2), rows: [...both('created', 1), row('source', 'dispatched', 0.5), row('target', 'dispatched', 1.5)] });
    expect(ev(early, 'dispatched', 'source').outOfOrder).toBe(true);
    expect(early.problems.find((p) => p.facet === 'outOfOrder')!.system).toBe('source');
  });

  it('lag between the systems: Vertrax 70 min late is Review → Delayed', () => {
    const r = run({ now: at(2), rows: [row('source', 'created', 0), row('target', 'created', 70 / 60)] });
    expect(r.problems).toEqual([{ stageId: 'created', system: 'target', rule: 'Vertrax slow', facet: 'lag', tier: 'REVIEW', kind: 'progression', detail: 'Vertrax 70 min after Ascend' }]);
    expect(r).toMatchObject({ status: 'DELAYED', tier: 'REVIEW' });
    // A lag under the threshold, or with no rule, is not a problem.
    expect(run({ now: at(2), rows: [row('source', 'created', 0), row('target', 'created', 0.5)] }).problems).toEqual([]);
    expect(evaluateFlow({ flow: NO_RULES, now: at(2), keyMap: [km()], rows: [row('source', 'created', 0), row('target', 'created', 3)] }).instances[0]!.problems).toEqual([]);
  });

  it('source lag rule', () => {
    const f = flowOf(YAML('health_rules:\n  - name: Ascend slow\n    when: { source_lag_minutes_gte: 30 }\n    tier: review\n'));
    const r = evaluateFlow({ flow: f, now: at(2), keyMap: [km()], rows: [row('source', 'created', 1), row('target', 'created', 0)] }).instances[0]!;
    expect(r.problems[0]).toMatchObject({ rule: 'Ascend slow', system: 'source', detail: 'Ascend 60 min after Vertrax' });
  });
});

describe('many, repeatable, applies_to and disabled stages', () => {
  const base = [...both('created', 0), ...both('dispatched', 1)];
  it('split deliveries with matching totals: no problem', () => {
    const r = run({
      now: at(10),
      rows: [
        ...base,
        row('source', 'delivered', 5, { lineKey: 'T1', totals: { net: '60.25' } }),
        row('source', 'delivered', 6, { lineKey: 'T2', totals: { net: '40' } }),
        row('target', 'delivered', 5, { lineKey: 'T1', totals: { net: '60.250' } }),
        row('target', 'delivered', 6, { lineKey: 'T2', totals: { net: '40.00' } }),
      ],
    });
    expect(ev(r, 'delivered', 'source')).toMatchObject({ state: 'DONE', occurrences: 2, totals: { net: '100.25' }, firstAt: at(5), latestAt: at(6) });
    expect(r.problems.filter((p) => p.stageId === 'delivered')).toEqual([]);
  });

  it('split deliveries with a missing line: count differs (Review) and totals differ (Extreme)', () => {
    const r = run({
      now: at(10),
      rows: [
        ...base,
        row('source', 'delivered', 5, { lineKey: 'T1', totals: { net: '60' } }),
        row('source', 'delivered', 6, { lineKey: 'T2', totals: { net: '40' } }),
        row('target', 'delivered', 5, { lineKey: 'T1', totals: { net: '60' } }),
      ],
    });
    const delivered = r.problems.filter((p) => p.stageId === 'delivered');
    expect(delivered.map((p) => [p.rule, p.tier, p.detail])).toEqual([
      ['Delivery count differs', 'REVIEW', 'Count 2 in Ascend vs 1 in Vertrax'],
      ['Delivered totals differ', 'EXTREME', 'Totals differ: net 100 vs 60'],
    ]);
    expect(r.status).toBe('BROKEN');
  });

  it('non-numeric totals are skipped; a line without line_key counts on its own', () => {
    const r = run({
      now: at(10),
      rows: [...base, row('source', 'delivered', 5, { totals: { net: 'n/a' } }), row('source', 'delivered', 5, { totals: { net: '1' } })],
    });
    expect(ev(r, 'delivered', 'source')).toMatchObject({ occurrences: 2, totals: { net: '1' } });
  });

  it('re-dispatch: the latest assignment counts for timing, all are counted', () => {
    const r = run({ now: at(30), rows: [...both('created', 0), ...both('dispatched', 1), ...both('dispatched', 20)] });
    expect(ev(r, 'dispatched', 'source')).toMatchObject({ occurrences: 2, firstAt: at(1), latestAt: at(20) });
    expect(ev(r, 'delivered', 'source')).toMatchObject({ state: 'PENDING', dueAt: at(68) });
    // Without the re-dispatch, delivery would be due at 49h.
    expect(ev(run({ now: at(30), rows: [...both('created', 0), ...both('dispatched', 1)] }), 'delivered', 'source').dueAt).toEqual(at(49));
  });

  it('applies_to matches attribute values loosely (true / "Y" / 1)', () => {
    for (const worked of [true, 'Y', 1, 'yes', 'TRUE']) {
      const r = run({ now: at(7), keyMap: [km({ attributes: { worked } })], rows: happyRows() });
      expect(ev(r, 'invoiced', 'source').state).toBe('PENDING');
    }
    expect(attributeMatches('N', false)).toBe(true);
    expect(attributeMatches(null, '')).toBe(true);
    expect(attributeMatches('east', 'East ')).toBe(true);
    expect(attributeMatches(undefined, true)).toBe(false);
  });

  it('FH §13.8: enabling the inventory stage is a YAML change only (same rows, same clock)', () => {
    const rows = [...happyRows(), row('source', 'moved', 6)]; // moved in Ascend, never in Vertrax
    const input = { now: at(9), keyMap: [km()], rows };
    const off = evaluateFlow({ flow: FLOW, ...input }).instances[0]!;
    expect(ev(off, 'moved', 'source').state).toBe('NA');
    expect(ev(off, 'moved', 'target').state).toBe('NA');
    expect(off.problems.filter((p) => p.stageId === 'moved')).toEqual([]);
    expect(off.status).toBe('COMPLETED');

    const on = flowOf(YAML().replace('within: 2h, enabled: false }', 'within: 2h }'));
    const r = evaluateFlow({ flow: on, ...input }).instances[0]!;
    expect(ev(r, 'moved', 'source')).toMatchObject({ state: 'DONE' });
    expect(ev(r, 'moved', 'target')).toMatchObject({ state: 'MISSING', overdue: true, dueAt: at(7) }); // delivered 5h + 2h
    expect(r.problems).toEqual(expect.arrayContaining([expect.objectContaining({ stageId: 'moved', system: 'target', tier: 'EXTREME', rule: 'Stage missing in Vertrax' })]));
    expect(r.status).toBe('BROKEN');
  });

  it('a stage after a skipped stage measures from the nearest applicable predecessor', () => {
    const f = flowOf(
      YAML().replace('  - { id: moved, label: Moved, check: mv, time: at, after: delivered, within: 2h, enabled: false }', '  - { id: moved, label: Moved, check: mv, time: at, after: invoiced, within: 2h }'),
    );
    const r = evaluateFlow({ flow: f, now: at(7), keyMap: [km()], rows: happyRows() }).instances[0]!;
    expect(ev(r, 'moved', 'source')).toMatchObject({ state: 'PENDING', dueAt: at(8) }); // completed at 6h + 2h
  });

  it('a stage whose predecessors are all skipped measures from the start time', () => {
    const only = flowOf(
      YAML()
        .replace('  - { id: created, label: Created, check: orders, time: created_at, compare: true }', '  - { id: created, label: Created, check: orders, time: created_at, applies_to: { worked: true } }')
        .replace('after: created, within: 24h', 'after: created, within: 3h'),
    );
    const r = evaluateFlow({ flow: only, now: at(1), keyMap: [km()], rows: [] }).instances[0]!;
    expect(ev(r, 'dispatched', 'source')).toMatchObject({ state: 'PENDING', dueAt: at(3) });
  });
});

describe('endings, corrections and timeout', () => {
  it('completed in both systems → Completed and closed with a reason', () => {
    const r = run({ now: at(7), rows: happyRows() });
    expect(r).toMatchObject({ status: 'COMPLETED', tier: 'MATCH', endingSource: 'complete', endingTarget: 'complete', closedAt: at(7) });
    expect(r.transition).toEqual({ fromStatus: null, toStatus: 'COMPLETED', fromTier: null, toTier: 'MATCH', reason: 'Completed in both systems' });
  });

  it('a later stage still within its limit keeps an ended instance open (invoice after completion)', () => {
    const worked = { attributes: { worked: true } };
    const open = run({ now: at(7), keyMap: [km(worked)], rows: happyRows() });
    expect(open).toMatchObject({ status: 'HEALTHY', closedAt: null });
    const late = run({ now: at(31), keyMap: [km(worked)], rows: happyRows(), prior: [priorOf(open)] });
    // Missing in both with no matching rule: Review (MR A2), so Delayed; closed with the problem as reason.
    expect(late).toMatchObject({ status: 'DELAYED', closedAt: at(31) });
    expect(late.transition!.reason).toBe('Ended in both systems with problems: Missing in Ascend and Vertrax');
  });

  it('cancelled in both → Cancelled; later stages are n/a', () => {
    const r = run({ now: at(3), rows: [...both('created', 0)], endingRows: [{ system: 'source', ending: 'cancelled', id: 'A1', time: at(2) }, { system: 'target', ending: 'cancelled', id: 'V1', time: at(2.1) }] });
    expect(r).toMatchObject({ status: 'CANCELLED', endingSource: 'cancelled', endingTarget: 'cancelled', closedAt: at(3) });
    expect(ev(r, 'dispatched', 'source').state).toBe('NA');
    expect(r.transition!.reason).toBe('Cancelled in both systems');
  });

  it('cancelled in one system only: fine within the ending limit, then missing on the other side', () => {
    const endingRows = [{ system: 'source' as const, ending: 'cancelled', id: 'A1', time: at(2) }];
    const rows = [...both('created', 0), row('target', 'dispatched', 1)];
    const soon = run({ now: at(2.5), rows, endingRows });
    expect(soon.problems).toEqual([]);
    expect(soon.status).toBe('HEALTHY');
    const late = run({ now: at(3.5), rows, endingRows });
    expect(late.problems).toEqual([
      { stageId: 'ending:cancelled', system: 'target', rule: 'Stage missing in Vertrax', facet: 'missing', tier: 'EXTREME', kind: 'progression', detail: 'Missing in Vertrax' },
    ]);
    expect(late.status).toBe('BROKEN');
    expect(late.closedAt).toBeNull();
  });

  it('a cancel ending with its own within', () => {
    const f = flowOf(YAML().replace('    from_any_stage: true\n', '').replace('cancelled: { check: canc, time: at, from_any_stage: true }', 'cancelled: { check: canc, time: at, within: 4h }'));
    const r = evaluateFlow({ flow: f, now: at(5), keyMap: [km()], rows: both('created', 0), endingRows: [{ system: 'target', ending: 'cancelled', id: 'V1', time: at(2) }] }).instances[0]!;
    expect(r.problems).toEqual([]);
  });

  it('ended differently → Extreme, Broken, closed', () => {
    const r = run({ now: at(7), rows: happyRows().filter((x) => !(x.system === 'source' && x.stageId === 'completed')), endingRows: [{ system: 'source', ending: 'cancelled', id: 'A1', time: at(5.5) }] });
    expect(r.problems).toEqual([
      { stageId: null, system: null, rule: 'Ended differently', facet: 'endingDiffers', tier: 'EXTREME', kind: 'progression', detail: 'Ended differently (Ascend: cancelled, Vertrax: complete)' },
    ]);
    expect(r).toMatchObject({ status: 'BROKEN', closedAt: at(7) });
    expect(r.transition!.reason).toBe('Ended in both systems with problems: Ended differently (Ended differently (Ascend: cancelled, Vertrax: complete))');
  });

  it('a correction within reopens_for reopens a closed instance and recomputes totals', () => {
    const closed = run({ now: at(7), rows: happyRows() });
    const corrected = happyRows().map((x) => (x.system === 'target' && x.stageId === 'delivered' ? { ...x, totals: { net: '90.50' } } : x));
    const reopened = run({ now: at(30), rows: corrected, corrections: [{ system: 'target', id: 'V1', time: at(29) }], prior: [priorOf(closed)] });
    expect(reopened).toMatchObject({ status: 'BROKEN', reopenedAt: at(30), closedAt: at(30) });
    expect(reopened.problems[0]).toMatchObject({ rule: 'Delivered totals differ', detail: 'Totals differ: net 100.5 vs 90.5' });
    expect(reopened.transition!.reason).toBe('Reopened by a correction; ended in both systems with problems: Delivered totals differ (Totals differ: net 100.5 vs 90.5)');
    // The same correction does not reopen it again in the next run.
    expect(evaluateFlow({ flow: FLOW, now: at(31), keyMap: [km()], rows: corrected, corrections: [{ system: 'target', id: 'V1', time: at(29) }], prior: [priorOf(reopened)] }).instances).toEqual([]);
  });

  it('a correction outside reopens_for, or before the close, leaves a closed instance alone', () => {
    const closed = priorOf(run({ now: at(7), rows: happyRows() }));
    const out = (hours: number) => evaluateFlow({ flow: FLOW, now: at(hours + 1), keyMap: [km()], rows: happyRows(), corrections: [{ system: 'source', id: 'A1', time: at(hours) }], prior: [closed] });
    expect(out(7 + 7 * 24 + 1).instances).toEqual([]);
    expect(out(6.5).instances).toEqual([]);
    expect(out(7 + 7 * 24 - 1).instances).toHaveLength(1);
  });

  it('timeout → Broken and closed with a reason', () => {
    const r = run({ now: at(73), rows: [...both('created', 0), ...both('dispatched', 1), ...both('delivered', 30, { lineKey: 'T1', totals: { net: '1' } })] });
    expect(r.problems.at(-1)).toEqual({ stageId: null, system: null, rule: null, facet: 'timeout', tier: 'EXTREME', kind: 'progression', detail: 'Still open after 3d' });
    expect(r).toMatchObject({ status: 'BROKEN', closedAt: at(73) });
    expect(r.transition!.reason).toBe('Timed out: still open after 3d');
  });
});

describe('health rules and status precedence', () => {
  it('first match wins', () => {
    const f = flowOf(YAML('health_rules:\n  - name: First\n    when: { target: missing }\n    tier: review\n  - name: Second\n    when: { target: missing, overdue: true }\n    tier: extreme\n'));
    const r = evaluateFlow({ flow: f, now: at(1), keyMap: [km({ targetId: null })], rows: [row('source', 'created', 0)] }).instances[0]!;
    expect(r.problems[0]).toMatchObject({ rule: 'First', tier: 'REVIEW' });
    expect(r.status).toBe('DELAYED');
  });

  it('a catch-all rule for a stage addresses every problem of that stage', () => {
    const f = flowOf(YAML('health_rules:\n  - name: Vertrax setup is slow\n    when: { stage: in_v }\n    tier: expected\n'));
    const r = evaluateFlow({ flow: f, now: at(1), keyMap: [km({ targetId: null })], rows: [row('source', 'created', 0)] }).instances[0]!;
    expect(r).toMatchObject({ problems: [], status: 'HEALTHY', tier: 'EXPECTED' });
  });

  it('defaults: without health_rules missing and out of order are Extreme; with rules, unmatched problems are Review', () => {
    const rows = [row('source', 'created', 0)];
    const none = evaluateFlow({ flow: NO_RULES, now: at(1), keyMap: [km({ targetId: null })], rows }).instances[0]!;
    expect(none.problems[0]).toMatchObject({ rule: null, tier: 'EXTREME' });
    const other = flowOf(YAML('health_rules:\n  - name: Unrelated\n    when: { count_differs: true }\n    tier: extreme\n'));
    const some = evaluateFlow({ flow: other, now: at(1), keyMap: [km({ targetId: null })], rows }).instances[0]!;
    expect(some.problems[0]).toMatchObject({ rule: null, tier: 'REVIEW' });
    expect(some.status).toBe('DELAYED');
  });

  it('values: use_rule_set takes the tier from the comparison; Review values → Diverged', () => {
    const r = run({ now: at(0.5), rows: both('created', 0), valueTiers: { K1: { created: 'REVIEW' } } });
    expect(r.problems).toEqual([{ stageId: 'created', system: null, rule: 'Stage values differ', facet: 'value', tier: 'REVIEW', kind: 'value', detail: 'Values differ' }]);
    expect(r).toMatchObject({ status: 'DIVERGED', tier: 'REVIEW' });
    expect(ev(r, 'created', 'source').worstValueTier).toBe('REVIEW');
    expect(run({ now: at(0.5), rows: both('created', 0), valueTiers: { K1: { created: 'EXPECTED' } } })).toMatchObject({ status: 'HEALTHY', tier: 'EXPECTED', problems: [] });
    // Without a use_rule_set rule, the comparison's tier still applies.
    const f = flowOf(YAML('health_rules:\n  - name: Lag\n    when: { target_lag_minutes_gte: 5 }\n    tier: review\n'));
    expect(evaluateFlow({ flow: f, now: at(0.5), keyMap: [km()], rows: both('created', 0), valueTiers: { K1: { created: 'EXTREME' } } }).instances[0]!).toMatchObject({ status: 'DIVERGED', tier: 'EXTREME' });
  });

  it('precedence: Broken over Diverged over Delayed', () => {
    const lagAndValues = run({ now: at(2), rows: [row('source', 'created', 0), row('target', 'created', 70 / 60)], valueTiers: { K1: { created: 'REVIEW' } } });
    expect(lagAndValues.status).toBe('DIVERGED');
    const missingAndValues = run({ now: at(1), keyMap: [km({ targetId: null })], rows: both('created', 0), valueTiers: { K1: { created: 'EXTREME' } } });
    expect(missingAndValues).toMatchObject({ status: 'BROKEN', tier: 'EXTREME' });
    const ended = run({ now: at(7), rows: happyRows(), valueTiers: { K1: { created: 'REVIEW' } } });
    expect(ended).toMatchObject({ status: 'DIVERGED', closedAt: at(7) });
  });
});

describe('transitions, idempotency and run stats', () => {
  it('first seen, unchanged, worse, back on track', () => {
    const first = run({ now: at(0.2), rows: both('created', 0) });
    expect(first.transition).toEqual({ fromStatus: null, toStatus: 'HEALTHY', fromTier: null, toTier: 'MATCH', reason: 'First seen' });
    expect(first.isNew).toBe(true);
    const same = run({ now: at(0.3), rows: both('created', 0), prior: [priorOf(first)] });
    expect(same.transition).toBeNull();
    const sourceOnly = run({ now: at(0.2), rows: [row('source', 'created', 0)] });
    const lag = run({ now: at(2), rows: [row('source', 'created', 0), row('target', 'created', 70 / 60)], prior: [priorOf(sourceOnly)] });
    expect(lag.transition).toEqual({ fromStatus: 'HEALTHY', toStatus: 'DELAYED', fromTier: 'MATCH', toTier: 'REVIEW', reason: 'Vertrax slow (Vertrax 70 min after Ascend)' });
    const back = run({ now: at(2), rows: both('created', 0), prior: [priorOf(lag)] });
    expect(back.transition!.reason).toBe('Back on track');
  });

  it('the worst problem gives the reason', () => {
    const r = run({ now: at(2), keyMap: [km({ targetId: null })], rows: [row('source', 'created', 0), row('target', 'created', 70 / 60)] });
    expect(r.transition!.reason).toBe('Not created in Vertrax (Missing in Vertrax)');
  });

  it('same input → same output (FH §11)', () => {
    const input: FlowInput = {
      flow: FLOW,
      now: at(10),
      keyMap: [km(), km({ key: 'K2', sourceId: 'A2', targetId: 'V2' }), km({ key: 'K0', sourceId: 'A0', targetId: null })],
      rows: [...happyRows(), row('source', 'created', 1, { id: 'A2' }), row('target', 'created', 4, { id: 'V9' })],
      endingRows: [{ system: 'source', ending: 'cancelled', id: 'A0', time: at(3) }],
    };
    const a = evaluateFlow(input);
    expect(evaluateFlow(input)).toEqual(a);
    expect(a.instances.map((i) => i.flowKey)).toEqual(['K0', 'K1', 'K2']);
  });

  it('funnel stats count each stage state per system', () => {
    const out = evaluateFlow({
      flow: FLOW,
      now: at(2),
      keyMap: [km(), km({ key: 'K2', sourceId: 'A2', targetId: null })],
      rows: [...both('created', 0), row('source', 'created', 1, { id: 'A2' })],
    });
    expect(out.stats.find((s) => s.stageId === 'created' && s.system === 'target')).toEqual({ stageId: 'created', system: 'target', done: 1, pending: 1, missing: 0, waiting: 0, na: 0 });
    expect(out.stats.find((s) => s.stageId === 'in_v' && s.system === 'target')).toMatchObject({ done: 1, missing: 1 });
    expect(out.stats.find((s) => s.stageId === 'delivered' && s.system === 'source')).toMatchObject({ waiting: 2 });
    expect(out.stats.find((s) => s.stageId === 'moved' && s.system === 'source')).toMatchObject({ na: 2 });
    expect(out.stats).toHaveLength(FLOW.stages.length * 2);
  });
});

describe('health helpers', () => {
  const facts = (over: Partial<StageFacts> = {}): StageFacts => ({
    kind: 'stage',
    stage: 's',
    source: 'DONE',
    target: 'DONE',
    overdue: false,
    outOfOrder: false,
    counts: null,
    totals: null,
    targetLagMinutes: null,
    valueTier: null,
    systems: { source: 'A', target: 'B' },
    ...over,
  });

  it('totalsDiffer: abs or pct tolerance, decimal exact', () => {
    const t = { source: { net: '100', gross: '0.3' }, target: { net: '99', gross: '0.30' } };
    expect(totalsDiffer(t)).toBe('net 100 vs 99');
    expect(totalsDiffer(t, { withinAbs: '1' })).toBeNull();
    expect(totalsDiffer(t, { withinPct: '0.5' })).toBe('net 100 vs 99');
    expect(totalsDiffer(t, { withinPct: '1' })).toBeNull();
    expect(totalsDiffer({ source: { x: '0.1' }, target: { x: '0.10000000000000001' } }, { withinAbs: '0' })).toBe('x 0.1 vs 0.10000000000000001');
    expect(totalsDiffer({ source: { x: '1' }, target: {} })).toBe('x 1 vs 0');
    expect(totalsDiffer(null)).toBeNull();
  });

  it('conditionHolds for each predicate', () => {
    expect(conditionHolds({ source: 'done', target: 'pending' }, facts({ target: 'PENDING' }))).toBe(true);
    expect(conditionHolds({ target: 'pending' }, facts({ target: 'WAITING' }))).toBe(false);
    expect(conditionHolds({ target: 'na' }, facts({ target: 'NA' }))).toBe(true);
    expect(conditionHolds({ overdue: false }, facts())).toBe(true);
    expect(conditionHolds({ countDiffers: true }, facts({ counts: { source: 1, target: 2 } }))).toBe(true);
    expect(conditionHolds({ countDiffers: false }, facts({ counts: { source: 1, target: 2 } }))).toBe(false);
    expect(conditionHolds({ totalsDiffer: { withinAbs: '5' } }, facts({ totals: { source: { a: '1' }, target: { a: '2' } } }))).toBe(false);
    expect(conditionHolds({ targetLagMinutesGte: 10 }, facts())).toBe(false);
    expect(conditionHolds({ sourceLagMinutesGte: 10 }, facts({ targetLagMinutes: -10 }))).toBe(true);
    expect(conditionHolds({ stage: 'other' }, facts())).toBe(false);
    expect(conditionHolds({ endingDiffers: true }, facts())).toBe(false);
    expect(conditionHolds({ unmapped: false }, facts())).toBe(true);
    expect(conditionHolds({ endingDiffers: true }, { kind: 'ending', detail: '' })).toBe(true);
    expect(conditionHolds({ endingDiffers: true, overdue: true }, { kind: 'ending', detail: '' })).toBe(false);
    expect(conditionHolds({ stage: 's', unmapped: true }, { kind: 'unmapped', stage: 's', system: 'A' })).toBe(true);
    expect(conditionHolds({ stage: 's' }, { kind: 'ending', detail: '' })).toBe(false);
  });

  it('evaluateHealth reports every problem facet of an event', () => {
    const v = evaluateHealth(null, facts({ source: 'MISSING', target: 'MISSING', overdue: true, outOfOrder: true, counts: { source: 1, target: 2 }, totals: { source: { a: '1' }, target: { a: '2' } }, targetLagMinutes: 5, valueTier: 'EXPECTED' }));
    expect(v.map((x) => [x.facet, x.tier, x.detail])).toEqual([
      ['missing', 'EXTREME', 'Missing in A and B'],
      ['outOfOrder', 'EXTREME', 'Done before its predecessor'],
      ['countDiffers', 'REVIEW', 'Count 1 in A vs 2 in B'],
      ['totalsDiffer', 'REVIEW', 'Totals differ: a 1 vs 2'],
      ['value', 'EXPECTED', 'Values differ'],
    ]);
    expect(evaluateHealth(null, { kind: 'ending', detail: 'x' })).toMatchObject([{ facet: 'endingDiffers', tier: 'EXTREME' }]);
    expect(evaluateHealth([{ name: 'v', when: {}, tier: null, useRuleSet: true }], facts({ outOfOrder: true }))).toMatchObject([{ facet: 'outOfOrder', rule: null, tier: 'REVIEW' }]);
  });

  it('worstTier and formatDuration', () => {
    expect(worstTier(['EXPECTED', null, 'EXTREME', 'REVIEW'])).toBe('EXTREME');
    expect(worstTier([])).toBeNull();
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(24 * 60)).toBe('24h');
    expect(formatDuration(7 * 24 * 60)).toBe('7d');
  });
});

describe('problems accepted in triage (FH §6.1)', () => {
  // K5-like: split deliveries, a line missing in Vertrax: count differs (Review), totals differ (Extreme); ended in both.
  const splitRows = (): StageRow[] => [
    ...both('created', 0),
    ...both('dispatched', 1),
    row('source', 'delivered', 5, { lineKey: 'T1', totals: { net: '600' } }),
    row('source', 'delivered', 5.5, { lineKey: 'T2', totals: { net: '400' } }),
    row('target', 'delivered', 5, { lineKey: 'T1', totals: { net: '600' } }),
    ...both('completed', 6),
  ];

  it('signatures name the problem, not its values', () => {
    const r = run({ now: at(7), rows: splitRows() });
    expect(r).toMatchObject({ status: 'BROKEN', tier: 'EXTREME', closedAt: at(7) });
    expect(r.problems.map(problemSignature)).toEqual(['progression:delivered:*:countDiffers:Delivery count differs', 'progression:delivered:*:totalsDiffer:Delivered totals differ']);
  });

  it('an accepted problem is kept, marked accepted, and counts as Expected for status and tier', () => {
    const before = run({ now: at(5.2), rows: splitRows().filter((x) => x.stageId !== 'completed') });
    expect(before.status).toBe('BROKEN');
    const accepted = before.problems.map(problemSignature);
    const after = run({ now: at(7), rows: splitRows(), prior: [{ ...priorOf(before), status: 'HEALTHY', tier: 'EXPECTED', accepted }] });
    expect(after).toMatchObject({ status: 'COMPLETED', tier: 'EXPECTED', closedAt: at(7) });
    expect(after.problems.every((p) => p.accepted)).toBe(true);
    expect(ev(after, 'delivered', 'target').problems.every((p) => p.accepted)).toBe(true);
    expect(after.transition!.reason).toBe('Completed in both systems');
  });

  it('a new problem is not covered by an earlier acceptance', () => {
    const r = run({ now: at(7), rows: splitRows(), prior: [{ ...priorOf(run({ now: at(0.2), rows: both('created', 0) })), accepted: ['progression:delivered:*:countDiffers:Delivery count differs'] }] });
    expect(r).toMatchObject({ status: 'BROKEN', tier: 'EXTREME' });
    expect(r.problems.find((p) => p.facet === 'countDiffers')!.accepted).toBe(true);
    expect(r.problems.find((p) => p.facet === 'totalsDiffer')!.accepted).toBeUndefined();
  });

  it('a timeout is never accepted', () => {
    const r = run({ now: at(80), keyMap: [km()], rows: both('created', 0), prior: [{ ...priorOf(run({ now: at(0.2), rows: both('created', 0) })), accepted: ['progression:*:*:timeout:'] }] });
    expect(r).toMatchObject({ status: 'BROKEN', tier: 'EXTREME' });
    expect(r.problems.find((p) => p.facet === 'timeout')!.accepted).toBeUndefined();
  });

  it('statusOf: the same precedence the engine uses, from stored facts', () => {
    const p = (o: Partial<Problem>): Problem => ({ stageId: 's', system: null, rule: 'r', facet: 'missing', tier: 'EXTREME', kind: 'progression', detail: 'd', ...o });
    expect(statusOf({ problems: [p({ accepted: true })], bothEnded: true, cancelled: false, expected: false })).toEqual({ status: 'COMPLETED', tier: 'EXPECTED' });
    expect(statusOf({ problems: [p({ accepted: true }), p({ kind: 'value', facet: 'value', tier: 'REVIEW' })], bothEnded: false, cancelled: false, expected: false })).toEqual({ status: 'DIVERGED', tier: 'REVIEW' });
    expect(statusOf({ problems: [p({ facet: 'timeout', accepted: true })], bothEnded: false, cancelled: false, expected: false })).toEqual({ status: 'BROKEN', tier: 'EXTREME' });
    expect(statusOf({ problems: [], bothEnded: true, cancelled: true, expected: false })).toEqual({ status: 'CANCELLED', tier: 'MATCH' });
    expect(statusOf({ problems: [], bothEnded: false, cancelled: false, expected: true })).toEqual({ status: 'HEALTHY', tier: 'EXPECTED' });
  });
});
