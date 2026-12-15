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
