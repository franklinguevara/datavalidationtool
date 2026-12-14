import { describe, expect, it } from 'vitest';
import { parseRuleSet } from '@/lib/rules';
import { planProjectMigration, type ProjectForMigration } from './migration';

const NOW = new Date('2026-12-14T12:00:00Z');

function project(over: Partial<ProjectForMigration> = {}): ProjectForMigration {
  return {
    id: 'p1',
    name: 'Ascend vs Vertrax',
    scheduleType: 'MANUAL',
    scheduleConfig: { type: 'MANUAL' },
    cronExpressions: [],
    timezone: 'America/Chicago',
    ruleSetYaml: null,
    connections: [
      { id: 'cs', role: 'SOURCE', label: 'Ascend (SQL Server)', name: null, sqlFileName: 'source.sql', sqlFileContent: '-- @check a\nSELECT 1' },
      { id: 'ct', role: 'TARGET', label: 'Vertrax', name: null, sqlFileName: 'target.sql', sqlFileContent: '-- @check a\nSELECT 1' },
    ],
    checks: [
      { id: 'k1', name: 'a', disabled: false, sourceSql: 'SELECT 1', targetSql: 'SELECT 1' },
      { id: 'k2', name: 'b', disabled: false, sourceSql: 'SELECT 2', targetSql: 'SELECT 2' },
    ],
    acceptanceRules: [],
    ...over,
  };
}

const ok = (p: ProjectForMigration) => {
  const plan = planProjectMigration(p, NOW);
  if (!plan.ok) throw new Error(`expected a plan, got problems: ${plan.problems.join('; ')}`);
  return plan;
};

describe('connections (§11.1 step 1)', () => {
  it('name from the label, keeping a name already set', () => {
    const plan = ok(project());
    expect(plan.connections).toEqual([
      { id: 'cs', name: 'Ascend (SQL Server)' },
      { id: 'ct', name: 'Vertrax' },
    ]);
    const again = ok(project({ connections: project().connections.map((c) => ({ ...c, name: c.role === 'SOURCE' ? 'Kept' : null })) }));
    expect(again.connections[0]).toEqual({ id: 'cs', name: 'Kept' });
  });

  it('blank labels become "Source database" / "Target database"; equal labels are made unique', () => {
    const blank = ok(project({ connections: project().connections.map((c) => ({ ...c, label: '  ' })) }));
    expect(blank.connections.map((c) => c.name)).toEqual(['Source database', 'Target database']);
    const same = ok(project({ connections: project().connections.map((c) => ({ ...c, label: 'Postgres' })) }));
    expect(same.connections.map((c) => c.name)).toEqual(['Postgres', 'Postgres (target)']);
  });

  it('a project without both connections cannot be migrated', () => {
    const plan = planProjectMigration(project({ connections: [project().connections[0]] }), NOW);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.problems.join()).toMatch(/target connection/);
  });
});

describe('query set "Default" (§11.1 step 2)', () => {
  it('takes both files and all the project checks', () => {
    const plan = ok(project());
    expect(plan.querySet).toEqual({
      name: 'Default',
      sourceFileName: 'source.sql',
      sourceFile: '-- @check a\nSELECT 1',
      targetFileName: 'target.sql',
      targetFile: '-- @check a\nSELECT 1',
      checkIds: ['k1', 'k2'],
    });
  });

  it('no target file = reuse the source file (SPEC §5.3)', () => {
    const conns = project().connections.map((c) => (c.role === 'TARGET' ? { ...c, sqlFileName: null, sqlFileContent: null } : c));
    const plan = ok(project({ connections: conns }));
    expect(plan.querySet.targetFile).toBeNull();
    expect(plan.querySet.targetFileName).toBeNull();
  });

  it('a project without a source file cannot be migrated', () => {
    const conns = project().connections.map((c) => (c.role === 'SOURCE' ? { ...c, sqlFileContent: null } : c));
    const plan = planProjectMigration(project({ connections: conns }), NOW);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.problems.join()).toMatch(/source queries file/);
  });
});

describe('monitor "Default" (§11.1 step 3)', () => {
  it('source/target connections, the project schedule and timezone; every check enabled → ALL', () => {
    const plan = ok(project({ scheduleType: 'DAILY', scheduleConfig: { type: 'DAILY', time: '06:00' }, cronExpressions: ['0 6 * * *'] }));
    expect(plan.monitor).toEqual({
      name: 'Default',
      sourceConnectionId: 'cs',
      targetConnectionId: 'ct',
      checkSelection: 'ALL',
      scheduleType: 'DAILY',
      scheduleConfig: { type: 'DAILY', time: '06:00' },
      cronExpressions: ['0 6 * * *'],
      timezone: 'America/Chicago',
      windowMode: 'NONE',
    });
  });

  it('disabled checks are left out of the selection', () => {
    const checks = project().checks.map((c) => (c.name === 'b' ? { ...c, disabled: true } : c));
    expect(ok(project({ checks })).monitor.checkSelection).toEqual(['a']);
  });

  it('window PREVIOUS_INTERVAL when scheduled and a check uses the placeholders (D-113), else NONE', () => {
    const checks = [{ id: 'k1', name: 'a', disabled: false, sourceSql: 'SELECT * FROM t WHERE ts >= {{window_start}}', targetSql: 'SELECT 1' }];
    const scheduled = { scheduleType: 'EVERY_N_HOURS', scheduleConfig: { type: 'EVERY_N_HOURS', everyHours: 4, minute: 0 }, cronExpressions: ['0 */4 * * *'] };
    expect(ok(project({ ...scheduled, checks })).monitor.windowMode).toBe('PREVIOUS_INTERVAL');
    expect(ok(project({ checks })).monitor.windowMode).toBe('NONE'); // manual: no interval to take
    expect(ok(project(scheduled)).monitor.windowMode).toBe('NONE'); // no placeholders
  });
});

describe('rule set (§11.1 step 5, D-112, D-116)', () => {
  const rule = (over: Partial<ProjectForMigration['acceptanceRules'][number]> = {}): ProjectForMigration['acceptanceRules'][number] => ({
    id: 'r1',
    checkName: 'customers_full_compare',
    defectType: 'VALUE_MISMATCH',
    key: null,
    column: 'email',
    reason: 'Customers updated emails',
    expiresAt: null,
    enabled: true,
    ...over,
  });

  it('no acceptance rules and no demo rule set → no rule set', () => {
    expect(ok(project()).ruleSet).toBeNull();
  });

  it('acceptance rules become Expected rules in "Migrated acceptance rules" that parse and classify like Phase 2', () => {
    const plan = ok(project({ acceptanceRules: [rule(), rule({ id: 'r2', key: { id: '42' }, column: null, defectType: 'MISSING_IN_TARGET', reason: 'Closed account' })] }));
    expect(plan.ruleSet?.name).toBe('Migrated acceptance rules');
    const parsed = parseRuleSet(plan.ruleSet!.yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    expect(parsed.ruleSet.name).toBe('Migrated acceptance rules');
    expect(parsed.ruleSet.unmatchedTier).toBe('REVIEW');
    expect(parsed.ruleSet.rules.map((r) => ({ when: r.when, tier: r.tier, note: r.note }))).toEqual([
      { when: { checks: ['customers_full_compare'], defect_types: ['VALUE_MISMATCH'], columns: ['email'] }, tier: 'EXPECTED', note: 'Customers updated emails' },
      { when: { checks: ['customers_full_compare'], defect_types: ['MISSING_IN_TARGET'], keys: [{ id: '42' }] }, tier: 'EXPECTED', note: 'Closed account' },
    ]);
    expect(new Set(parsed.ruleSet.rules.map((r) => r.name)).size).toBe(2);
    expect(plan.droppedAcceptanceRules).toEqual([]);
  });

  it('expired rules are dropped and reported; disabled rules are kept disabled', () => {
    const plan = ok(project({ acceptanceRules: [rule({ id: 'old', expiresAt: new Date('2026-12-01T00:00:00Z') }), rule({ id: 'off', enabled: false, column: 'phone' })] }));
    expect(plan.droppedAcceptanceRules).toEqual([{ id: 'old', reason: 'expired' }]);
    const parsed = parseRuleSet(plan.ruleSet!.yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    expect(parsed.ruleSet.rules.map((r) => [r.when.columns, r.enabled])).toEqual([[['phone'], false]]);
  });

  it('only expired rules and no demo rule set → no rule set', () => {
    expect(ok(project({ acceptanceRules: [rule({ expiresAt: new Date('2026-01-01T00:00:00Z') })] })).ruleSet).toBeNull();
  });

  it('keys with numbers-as-text and odd characters survive the YAML round trip exactly', () => {
    const plan = ok(project({ acceptanceRules: [rule({ key: { id: '007', name: 'O\'Brien: "x"', region: null } })] }));
    const parsed = parseRuleSet(plan.ruleSet!.yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    expect(parsed.ruleSet.rules[0].when.keys).toEqual([{ id: '007', name: 'O\'Brien: "x"', region: null }]);
  });

  const DEMO = `version: 1
name: transaction-rules
unmatched_tier: review
# keep this comment
rules:
  - name: Missing customer
    when: { defect_types: [MISSING_IN_TARGET] }
    tier: extreme
`;

  it('demo rule set alone keeps its YAML text and its name', () => {
    const plan = ok(project({ ruleSetYaml: DEMO }));
    expect(plan.ruleSet).toEqual({ name: 'transaction-rules', yaml: DEMO });
  });

  it('both: acceptance rules first, then the demo rules, in the demo rule set (comments kept)', () => {
    const plan = ok(project({ ruleSetYaml: DEMO, acceptanceRules: [rule({ defectType: 'MISSING_IN_TARGET', column: null, key: { id: '42' } })] }));
    expect(plan.ruleSet!.name).toBe('transaction-rules');
    expect(plan.ruleSet!.yaml).toContain('# keep this comment');
    const parsed = parseRuleSet(plan.ruleSet!.yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    expect(parsed.ruleSet.rules.map((r) => r.tier)).toEqual(['EXPECTED', 'EXTREME']);
  });

  it('migrated rule names never collide with demo rule names', () => {
    const demo = DEMO.replace('Missing customer', '"Accepted: customers_full_compare / VALUE_MISMATCH / email"');
    const plan = ok(project({ ruleSetYaml: demo, acceptanceRules: [rule()] }));
    const parsed = parseRuleSet(plan.ruleSet!.yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    expect(parsed.ruleSet.rules.map((r) => r.name)).toEqual([
      'Accepted: customers_full_compare / VALUE_MISMATCH / email (2)',
      'Accepted: customers_full_compare / VALUE_MISMATCH / email',
    ]);
  });

  it('an invalid demo rule set blocks the project with a problem, not a crash', () => {
    const plan = planProjectMigration(project({ ruleSetYaml: 'version: 2\nrules: []\n' }), NOW);
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.problems.join()).toMatch(/rule set/);
  });
});
