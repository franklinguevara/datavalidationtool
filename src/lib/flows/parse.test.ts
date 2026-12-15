import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDuration, parseFlow } from './parse';
import type { FlowParseResult } from './types';

const EXAMPLE = readFileSync(path.resolve(__dirname, '../../../examples/fuel-order-flow.yaml'), 'utf8');

const MIN = `version: 1
flow: f
label: F
entity: order
track_for: 24h
systems: { source: a, target: b }
key_map:
  connection: bridge
  check: key_map
  key: flow_id
  source_id: a_id
  target_id: b_id
  started_at: created_at
  attributes: [region, worked]
stages:
  - id: created
    label: Created
    check: orders
    time: created_at
  - id: shipped
    label: Shipped
    check: shipments
    time: shipped_at
    after: created
    within: 2h
endings:
  done:
    when_stage_done: shipped
`;

function ok(r: FlowParseResult) {
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r;
}
const errors = (yaml: string, ctx?: Parameters<typeof parseFlow>[1]) => {
  const r = parseFlow(yaml, ctx);
  return r.ok ? [] : r.errors.map((e) => e.message);
};
const warnings = (yaml: string, ctx?: Parameters<typeof parseFlow>[1]) => parseFlow(yaml, ctx).warnings.map((w) => w.message);
/** MIN with its second stage's lines replaced. */
const withStage2 = (lines: string) => MIN.replace(/  - id: shipped[\s\S]*?(?=endings:)/, lines);

describe('parseDuration', () => {
  it('reads m, h and d', () => {
    expect(parseDuration('45m')).toBe(45);
    expect(parseDuration('72h')).toBe(72 * 60);
    expect(parseDuration('7d')).toBe(7 * 24 * 60);
    for (const bad of ['', '0h', '1.5h', 'h', '10s', '3 h', '-1h']) expect(parseDuration(bad)).toBeNull();
  });
});

describe('parseFlow: the example flow (FH §2.1)', () => {
  it('parses examples/fuel-order-flow.yaml', () => {
    const { flow, warnings: w } = ok(parseFlow(EXAMPLE));
    expect(flow).toMatchObject({ flow: 'fuel_order', label: 'Fuel order', entity: 'order', trackForMinutes: 72 * 60, systems: { source: 'ascend', target: 'vertrax' } });
    expect(flow.keyMap).toEqual({
      connection: 'bridge', check: 'order_key_map', key: 'smartdrops_order_id', sourceId: 'ascend_order_no', targetId: 've_order_id', startedAt: 'created_at',
      attributes: ['customer_number', 'region', 'worked_in_vertrax'],
    });
    expect(flow.stages.map((s) => s.id)).toEqual(['order_created', 'created_in_vertrax', 'dispatch_assigned', 'delivered', 'completed', 'invoiced', 'inventory_moved']);
    expect(flow.stages[1]).toMatchObject({ side: 'target_only', fromKeyMap: 'target_id', check: null, after: 'order_created', withinMinutes: 45 });
    expect(flow.stages[3]).toMatchObject({ cardinality: 'many', lineKey: 'delivery_ticket', totals: ['gross_gallons', 'net_gallons'], compare: true });
    expect(flow.stages[2]).toMatchObject({ repeatable: true });
    expect(flow.stages[5]).toMatchObject({ appliesTo: { worked_in_vertrax: true } });
    expect(flow.stages[6]).toMatchObject({ enabled: false });
    expect(flow.endings).toEqual([
      { name: 'complete', kind: 'complete', whenStageDone: 'completed', check: null, time: null, fromAnyStage: false, withinMinutes: null },
      { name: 'cancelled', kind: 'cancel', whenStageDone: null, check: 'cancellations', time: 'cancelled_at', fromAnyStage: true, withinMinutes: 60 },
    ]);
    expect(flow.corrections).toEqual({ check: 'corrections', time: 'corrected_at', reopensForMinutes: 7 * 24 * 60 });
    expect(flow.healthRules).toHaveLength(9);
    expect(flow.healthRules![0]).toEqual({ name: 'Not created in Vertrax', when: { stage: 'created_in_vertrax', target: 'missing', overdue: true }, tier: 'EXTREME', useRuleSet: false });
    expect(flow.healthRules![6]!.when).toEqual({ stage: 'delivered', totalsDiffer: { withinAbs: '0' } });
    expect(flow.healthRules![7]!.when).toEqual({ targetLagMinutesGte: 60 });
    expect(flow.healthRules![8]).toEqual({ name: 'Stage values differ', when: {}, tier: null, useRuleSet: true });
    // The disabled inventory stage is listed (A2), and 24h + 48h + 2h to "completed" exceeds track_for 72h (D-137).
    expect(w.map((x) => x.message)).toEqual([
      'Stage "inventory_moved" is disabled (enabled: false)',
      'track_for (72h) is shorter than the longest time-limit chain to the "complete" ending (74h): orders that use every limit would time out as Broken first',
    ]);
  });

  it('checks the example against its monitor: every check exists, compare needs a rule set', () => {
    const checks = ['order_key_map', 'orders', 'dispatch_assignments', 'deliveries', 'completions', 'invoices', 'inventory_movements', 'cancellations', 'corrections'];
    expect(parseFlow(EXAMPLE, { checkNames: checks, hasRuleSet: true }).ok).toBe(true);
    expect(errors(EXAMPLE, { checkNames: checks.filter((c) => c !== 'deliveries' && c !== 'order_key_map'), hasRuleSet: true })).toEqual([
      'key_map.check "order_key_map" is not a check of the monitor\'s query set',
      'Stage "delivered": check "deliveries" is not a check of the monitor\'s query set',
    ]);
    expect(warnings(EXAMPLE, { checkNames: checks, hasRuleSet: false })).toContain('Stages order_created, delivered, invoiced compare values, but the monitor has no rule set: every difference is Review');
  });
});

describe('parseFlow: defaults and variations', () => {
  it('fills defaults', () => {
    const { flow, warnings: w } = ok(parseFlow(MIN));
    expect(w).toEqual([]);
    expect(flow.stages[0]).toEqual({
      id: 'created', label: 'Created', check: 'orders', side: 'both', fromKeyMap: null, time: 'created_at', after: null, withinMinutes: null,
      cardinality: 'one', lineKey: null, totals: [], repeatable: false, appliesTo: null, compare: false, enabled: true,
    });
    expect(flow.corrections).toBeNull();
    expect(flow.healthRules).toBeNull();
  });

  it('key map on the target connection (A1 fallback) and no attributes', () => {
    const { flow } = ok(parseFlow(MIN.replace('connection: bridge', 'connection: target').replace('  attributes: [region, worked]\n', '').replace(/applies_to.*\n/, '')));
    expect(flow.keyMap).toMatchObject({ connection: 'target', attributes: [] });
  });

  it('health rule conditions of §2.5', () => {
    const { flow } = ok(parseFlow(`${MIN}health_rules:
  - name: Unmapped
    when: { unmapped: true }
    tier: review
  - name: Ascend slow
    when: { source_lag_minutes_gte: 30, stage: shipped, source: pending, target: na }
    tier: review
  - name: Totals pct
    when: { totals_differ: { within_pct: 0.5 }, count_differs: true }
    tier: extreme
  - name: Anything else
    when: {}
    tier: expected
`));
    expect(flow.healthRules!.map((r) => r.when)).toEqual([
      { unmapped: true },
      { sourceLagMinutesGte: 30, stage: 'shipped', source: 'pending', target: 'na' },
      { totalsDiffer: { withinPct: '0.5' }, countDiffers: true },
      {},
    ]);
    expect(flow.healthRules![3]!.tier).toBe('EXPECTED');
  });
});

describe('parseFlow: errors (FH §2.6)', () => {
  it('invalid YAML and non-mapping documents', () => {
    expect(errors('version: [1')[0]).toMatch(/YAML/);
    expect(errors('- a\n- b')[0]).toMatch(/mapping/);
  });

  it('unknown keys, with their line', () => {
    const r = parseFlow(MIN.replace('entity: order', 'entity: order\ncolour: blue').replace('    time: created_at\n', '    time: created_at\n    speed: fast\n'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: 'Unknown key "colour"', line: 5 }),
        expect.objectContaining({ message: 'stages[0]: unknown key "speed"' }),
      ]),
    );
  });

  it('missing required keys and wrong types', () => {
    expect(errors(MIN.replace('flow: f\n', ''))).toContain('flow is required');
    expect(errors(MIN.replace('version: 1', 'version: 2'))).toContain('version must be 1');
    expect(errors(MIN.replace('connection: bridge', 'connection: elsewhere'))).toContain('key_map.connection must be one of bridge, source, target');
    expect(errors(MIN.replace('    within: 2h\n', '    within: 2h\n    repeatable: yes please\n'))).toContain('stages[1].repeatable must be true or false');
  });

  it('durations', () => {
    expect(errors(MIN.replace('track_for: 24h', 'track_for: 1 day'))).toContain('track_for must be a duration such as 45m, 2h or 3d');
    expect(errors(MIN.replace('within: 2h', 'within: soon'))).toContain('Stage "shipped": within must be a duration such as 45m, 2h or 3d');
    expect(errors(`${MIN}corrections:\n  check: corrections\n  time: at\n  reopens_for: 0d\n`)).toContain('corrections.reopens_for must be a duration such as 45m, 2h or 3d');
  });

  it('stages: at least two, unique ids, after must name an earlier stage (no cycles)', () => {
    expect(errors(withStage2(''))).toContain('A flow needs at least 2 stages');
    expect(errors(withStage2('  - id: created\n    label: Again\n    check: x\n    time: t\n    after: created\n    within: 1h\n'))).toContain('Duplicate stage id "created"');
    expect(errors(withStage2('  - id: shipped\n    label: S\n    check: s\n    time: t\n    after: nowhere\n    within: 1h\n'))).toContain('Stage "shipped": after refers to unknown stage "nowhere"');
    expect(errors(withStage2('  - id: shipped\n    label: S\n    check: s\n    time: t\n    after: shipped\n    within: 1h\n'))).toContain('Stage "shipped": after must name an earlier stage ("shipped" is not before it)');
    const later = MIN.replace('    time: created_at\n  - id: shipped', '    time: created_at\n    after: shipped\n    within: 1h\n  - id: shipped');
    expect(errors(later)).toContain('Stage "created": after must name an earlier stage ("shipped" is not before it)');
  });

  it('stage shape: check or from_key_map, time, within with after, many with line_key', () => {
    expect(errors(withStage2('  - id: shipped\n    label: S\n    time: t\n    after: created\n    within: 1h\n'))).toContain('Stage "shipped" needs a check or from_key_map');
    expect(errors(withStage2('  - id: shipped\n    label: S\n    check: s\n    from_key_map: target_id\n    after: created\n    within: 1h\n'))).toContain('Stage "shipped": use either check or from_key_map, not both');
    expect(errors(withStage2('  - id: shipped\n    label: S\n    check: s\n    after: created\n    within: 1h\n'))).toContain('Stage "shipped": a stage with a check needs time (its timestamp column)');
    expect(errors(withStage2('  - id: shipped\n    label: S\n    check: s\n    time: t\n    within: 1h\n'))).toContain('Stage "shipped": within needs after (the stage it is measured from)');
    expect(errors(withStage2('  - id: shipped\n    label: S\n    check: s\n    time: t\n    after: created\n    within: 1h\n    cardinality: many\n'))).toContain('Stage "shipped": cardinality many needs line_key');
    expect(errors(withStage2('  - id: shipped\n    label: S\n    check: s\n    time: t\n    after: created\n    within: 1h\n    totals: [qty]\n'))).toContain('Stage "shipped": totals need cardinality many');
  });

  it('from_key_map and applies_to must use key map fields', () => {
    expect(errors(withStage2('  - id: shipped\n    label: S\n    from_key_map: ship_id\n    after: created\n    within: 1h\n'))).toContain('Stage "shipped": from_key_map "ship_id" is not a key map field (source_id, target_id, region, worked)');
    expect(errors(withStage2('  - id: shipped\n    label: S\n    check: s\n    time: t\n    after: created\n    within: 1h\n    applies_to: { colour: red }\n'))).toContain('Stage "shipped": applies_to uses "colour", which is not a key map attribute');
    expect(parseFlow(withStage2('  - id: shipped\n    label: S\n    from_key_map: target_id\n    side: target_only\n    after: created\n    within: 1h\n    applies_to: { worked: true }\n')).ok).toBe(true);
  });

  it('endings', () => {
    expect(errors(MIN.replace('  done:\n    when_stage_done: shipped\n', '  gone:\n    check: cancellations\n    time: at\n'))).toContain('endings need at least one when_stage_done ending');
    expect(errors(MIN.replace('when_stage_done: shipped', 'when_stage_done: lost'))).toContain('Ending "done": when_stage_done refers to unknown stage "lost"');
    expect(errors(MIN.replace('  done:\n    when_stage_done: shipped\n', '  done:\n    when_stage_done: shipped\n  gone:\n    time: at\n'))).toContain('Ending "gone" needs when_stage_done, or check and time');
    expect(errors(MIN.replace('  done:\n    when_stage_done: shipped\n', '  done:\n    when_stage_done: shipped\n    check: x\n'))).toContain('Ending "done": use either when_stage_done or check, not both');
    const cancel = (within: string) => MIN.replace('  done:\n    when_stage_done: shipped\n', `  done:\n    when_stage_done: shipped\n  gone:\n    check: c\n    time: at\n    within: ${within}\n`);
    expect(ok(parseFlow(cancel('2h'))).flow.endings[1]).toMatchObject({ kind: 'cancel', withinMinutes: 120 });
    expect(errors(cancel('later'))).toContain('Ending "gone": within must be a duration such as 45m, 2h or 3d');
    expect(errors(MIN.replace('when_stage_done: shipped', 'when_stage_done: shipped\n    within: 1h'))).toContain('Ending "done": within applies to cancel-type endings; a when_stage_done ending uses its stage\'s within');
  });

  it('health rules: unique names, tier or use_rule_set, known stage', () => {
    const rules = (body: string) => `${MIN}health_rules:\n${body}`;
    expect(errors(rules('  - name: a\n    when: {}\n    tier: review\n  - name: a\n    when: {}\n    tier: review\n'))).toContain('Duplicate health rule name "a"');
    expect(errors(rules('  - name: a\n    when: {}\n'))).toContain('Health rule "a" needs a tier (or use_rule_set: true)');
    expect(errors(rules('  - name: a\n    use_rule_set: true\n    tier: review\n'))).toContain('Health rule "a": use_rule_set takes its tier from the rule set; remove tier');
    expect(errors(rules('  - name: a\n    when: { stage: lost }\n    tier: review\n'))).toContain('Health rule "a": stage "lost" is not a stage of this flow');
    expect(errors(rules('  - name: a\n    when: { source: late }\n    tier: review\n'))).toContain('health_rules[0].when.source must be one of done, pending, missing, na');
    expect(errors(rules('  - name: a\n    when: {}\n    tier: match\n'))).toContain('health_rules[0].tier must be one of expected, review, extreme');
    expect(errors(rules('  - name: a\n    when: { totals_differ: {} }\n    tier: review\n'))).toContain('Health rule "a": totals_differ needs within_abs or within_pct');
  });
});

describe('parseFlow: warnings (FH §2.6)', () => {
  it('within under 30 minutes (sync lag, C9)', () => {
    expect(warnings(MIN.replace('within: 2h', 'within: 20m'))).toEqual(['Stage "shipped": within 20m is under 30 minutes; reference data and SmartDrops sync can lag 15–30 minutes (C9)']);
  });
});
