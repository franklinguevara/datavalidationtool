import { describe, expect, it } from 'vitest';
import { monitorInputSchema, type MonitorInput } from '../validation/monitor';
import { validateMonitor, type MonitorValidationContext } from './validate';

const input = (over: Record<string, unknown> = {}): MonitorInput =>
  monitorInputSchema.parse({ name: 'Hourly', sourceConnectionId: 'c1', targetConnectionId: 'c2', querySetId: 'q1', timezone: 'UTC', ...over });

const ctx = (over: Partial<MonitorValidationContext> = {}): MonitorValidationContext => ({
  monitorId: null,
  connections: [
    { id: 'c1', engine: 'POSTGRES' },
    { id: 'c2', engine: 'MYSQL' },
  ],
  querySet: {
    id: 'q1',
    checks: [
      { name: 'orders', sourceSql: 'SELECT * FROM o WHERE t >= {{window_start}}', targetSql: 'SELECT * FROM o WHERE t >= {{window_start}}' },
      { name: 'customers', sourceSql: 'SELECT * FROM c', targetSql: 'SELECT * FROM c' },
    ],
    firstUsedEngines: null,
  },
  ruleSet: null,
  monitors: [
    { id: 'm1', name: 'Upstream' },
    { id: 'm2', name: 'Other' },
  ],
  edges: [],
  maxDepth: 5,
  ...over,
});

const msgs = (r: { message: string }[]) => r.map((i) => i.message).join(' | ');

describe('validateMonitor (MR §2.6)', () => {
  it('a valid monitor has no errors', () => {
    const r = validateMonitor(input({ window: { mode: 'PREVIOUS_INTERVAL' }, schedule: { type: 'EVERY_N_HOURS', everyHours: 1, minute: 0 } }), ctx());
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
  it('source and target must differ and belong to the project', () => {
    expect(msgs(validateMonitor(input({ targetConnectionId: 'c1' }), ctx()).errors)).toMatch(/different connections/);
    expect(msgs(validateMonitor(input({ sourceConnectionId: 'zz' }), ctx()).errors)).toMatch(/connection of this project/);
  });
  it('selected checks must exist; an empty query set is an error', () => {
    expect(msgs(validateMonitor(input({ checkSelection: ['orders', 'nope'] }), ctx()).errors)).toMatch(/Not in the query set: nope/);
    expect(msgs(validateMonitor(input(), ctx({ querySet: { id: 'q1', checks: [], firstUsedEngines: null } })).errors)).toMatch(/no checks/);
    expect(msgs(validateMonitor(input(), ctx({ querySet: null })).errors)).toMatch(/query set of this project/);
  });
  it('ALL skips checks marked @disabled; naming a disabled check selects it (D-131)', () => {
    const onlyDisabled = { id: 'q1', checks: [{ name: 'old', sourceSql: 'SELECT 1', targetSql: 'SELECT 1', disabled: true }], firstUsedEngines: null };
    expect(msgs(validateMonitor(input(), ctx({ querySet: onlyDisabled })).errors)).toMatch(/no checks to run/);
    expect(validateMonitor(input({ checkSelection: ['old'] }), ctx({ querySet: onlyDisabled })).errors).toEqual([]);
  });
  it('the rule set must parse', () => {
    expect(msgs(validateMonitor(input({ ruleSetId: 'r1' }), ctx({ ruleSet: { id: 'r1', parses: false } })).errors)).toMatch(/rule set has errors/);
    expect(msgs(validateMonitor(input({ ruleSetId: 'r1' }), ctx()).errors)).toMatch(/rule set of this project/);
  });
  it('rejects chain loops and unknown upstream monitors', () => {
    const loop = validateMonitor(input({ upstream: [{ monitorId: 'm1' }] }), ctx({ monitorId: 'm2', edges: [{ upstreamId: 'm2', downstreamId: 'm1' }] }));
    expect(msgs(loop.errors)).toMatch(/loop/);
    expect(msgs(validateMonitor(input({ upstream: [{ monitorId: 'x' }] }), ctx()).errors)).toMatch(/belong to this project/);
    expect(msgs(validateMonitor(input({ upstream: [{ monitorId: 'm1' }, { monitorId: 'm1' }] }), ctx()).errors)).toMatch(/listed twice/);
  });
  it('freshness queries must be read-only', () => {
    const r = validateMonitor(input({ freshness: { targetSql: 'UPDATE t SET x = 1' } }), ctx());
    expect(r.errors.some((e) => e.path === 'freshness.targetSql')).toBe(true);
    expect(() => input({ freshness: {} })).toThrow(/freshness query/);
  });
  it('warns when placeholders have no window, or a window has no placeholders', () => {
    expect(msgs(validateMonitor(input(), ctx()).warnings)).toMatch(/no window/);
    expect(msgs(validateMonitor(input({ checkSelection: ['customers'], window: { mode: 'ROLLING', rollingMinutes: 60 } }), ctx()).warnings)).toMatch(/no effect/);
    // A chained monitor inherits the upstream window: no warning.
    expect(validateMonitor(input({ upstream: [{ monitorId: 'm1' }] }), ctx()).warnings).toEqual([]);
  });
  it('warns about a previous-interval window without a schedule', () => {
    expect(msgs(validateMonitor(input({ window: { mode: 'PREVIOUS_INTERVAL' } }), ctx()).warnings)).toMatch(/needs a schedule/);
  });
  it('warns on an engine mismatch with the engines the query set was first used with', () => {
    const r = validateMonitor(input({ checkSelection: ['customers'] }), ctx({ querySet: { ...ctx().querySet!, firstUsedEngines: { source: 'MSSQL', target: 'MYSQL' } } }));
    expect(msgs(r.warnings)).toMatch(/written for MSSQL on the source; this connection is POSTGRES/);
    expect(r.warnings).toHaveLength(1);
  });
});

describe('flow monitors (FH §1, §2.3)', () => {
  const FLOW_YAML = `
version: 1
flow: order
label: Order
entity: order
track_for: 72h
systems: { source: Ascend, target: Vertrax }
key_map: { connection: bridge, check: km, key: k, source_id: a_id, target_id: v_id, started_at: created_at }
stages:
  - { id: created, label: Created, check: orders, time: created_at, compare: true }
  - { id: shipped, label: Shipped, check: ships, time: at, after: created, within: 2h }
  - { id: packed, label: Packed, check: packs, time: at, after: created, enabled: false }
endings:
  complete: { when_stage_done: shipped }
  cancelled: { check: canc, time: at }
`;
  const check = (name: string, disabled = false) => ({ name, sourceSql: 'SELECT 1', targetSql: 'SELECT 1', disabled });
  const flowCtx = (over: Partial<MonitorValidationContext> = {}) =>
    ctx({
      connections: [
        { id: 'c1', engine: 'POSTGRES' },
        { id: 'c2', engine: 'MYSQL' },
        { id: 'c3', engine: 'MSSQL' },
      ],
      querySet: { id: 'q1', checks: [check('km'), check('orders'), check('ships'), check('canc'), check('id_translation')], firstUsedEngines: null },
      projectType: 'PARALLEL_ENVIRONMENT',
      flow: { id: 'f1', yaml: FLOW_YAML },
      ...over,
    });
  const flowInput = (over: Record<string, unknown> = {}) => input({ flowDefinitionId: 'f1', bridgeConnectionId: 'c3', ruleSetId: null, ...over });

  it('a valid flow monitor: no errors, and no window warnings (the flow sets its own look-back)', () => {
    const r = validateMonitor(flowInput(), flowCtx());
    expect(r.errors).toEqual([]);
    expect(msgs(r.warnings)).toBe('Flow: Stage "packed" is disabled (enabled: false) | Flow: Stages created compare values, but the monitor has no rule set: every difference is Review');
  });

  it('needs a parallel environment project and a flow of this project', () => {
    expect(msgs(validateMonitor(flowInput(), flowCtx({ projectType: 'MIGRATION_VALIDATION' })).errors)).toBe('Flow monitors need a parallel environment project');
    expect(msgs(validateMonitor(flowInput(), flowCtx({ flow: null })).errors)).toBe('Choose a flow definition of this project');
  });

  it('the flow’s checks must be in the query set and run by the monitor', () => {
    const missing = { id: 'q1', checks: [check('km'), check('orders'), check('ships')], firstUsedEngines: null };
    expect(msgs(validateMonitor(flowInput(), flowCtx({ querySet: missing })).errors)).toBe('Flow: Ending "cancelled": check "canc" is not a check of the monitor\'s query set');
    const disabled = { id: 'q1', checks: [check('km'), check('orders'), check('ships', true), check('canc')], firstUsedEngines: null };
    expect(msgs(validateMonitor(flowInput(), flowCtx({ querySet: disabled })).errors)).toBe('The flow uses check "ships", which this monitor does not run');
    expect(msgs(validateMonitor(flowInput({ checkSelection: ['km', 'orders', 'canc'] }), flowCtx()).errors)).toBe('The flow uses check "ships", which this monitor does not run');
  });

  it('a stored flow that no longer parses is an error', () => {
    expect(msgs(validateMonitor(flowInput(), flowCtx({ flow: { id: 'f1', yaml: 'version: 2' } })).errors)).toMatch(/^Flow: /);
  });

  it('bridge connection: needed for a bridge key map, of this project, a third connection, only with a flow', () => {
    expect(msgs(validateMonitor(flowInput({ bridgeConnectionId: null }), flowCtx()).errors)).toBe('The flow’s key map runs on the bridge connection: choose one');
    expect(msgs(validateMonitor(flowInput({ bridgeConnectionId: 'zz' }), flowCtx()).errors)).toBe('Choose a connection of this project');
    expect(msgs(validateMonitor(flowInput({ bridgeConnectionId: 'c1' }), flowCtx()).errors)).toBe('The bridge must be a third connection, not the source or target');
    expect(msgs(validateMonitor(input({ bridgeConnectionId: 'c3' }), flowCtx()).errors)).toBe('A bridge connection is only for flow monitors');
    // A key map on the target needs no bridge.
    const onTarget = { id: 'f1', yaml: FLOW_YAML.replace('connection: bridge', 'connection: target') };
    expect(validateMonitor(flowInput({ bridgeConnectionId: null }), flowCtx({ flow: onTarget })).errors).toEqual([]);
  });

  it('a rule set silences the no-rule-set warning', () => {
    expect(msgs(validateMonitor(flowInput({ ruleSetId: 'r1' }), flowCtx({ ruleSet: { id: 'r1', parses: true } })).warnings)).toBe('Flow: Stage "packed" is disabled (enabled: false)');
  });
});
