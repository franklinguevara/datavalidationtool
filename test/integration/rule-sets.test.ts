import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { PUT as putProjectRuleSetRoute } from '@/app/api/projects/[id]/rule-set/route';
import { POST as createMonitorRoute } from '@/app/api/projects/[id]/monitors/route';
import { POST as monitorRunNowRoute } from '@/app/api/monitors/[id]/runs/route';
import { GET as listRuleSetsRoute, POST as createRuleSetRoute } from '@/app/api/projects/[id]/rule-sets/route';
import { DELETE as deleteRuleSetRoute, GET as getRuleSetRoute, PUT as putRuleSetRoute } from '@/app/api/rule-sets/[id]/route';
import { GET as versionsRoute } from '@/app/api/rule-sets/[id]/versions/route';
import { POST as dryRunRoute } from '@/app/api/rule-sets/[id]/dry-run/route';
import { POST as validateRoute } from '@/app/api/rule-sets/validate/route';
import { POST as reclassifyRoute } from '@/app/api/runs/[runId]/reclassify/route';
import { GET as matchReportRoute } from '@/app/api/runs/[runId]/match-report/route';
import { GET as matchedKeysRoute } from '@/app/api/runs/[runId]/matched-keys.csv/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { executeRun } from '@/lib/runs/execute-run';
import { readTierCounts } from '@/lib/runs/tier-counts';
import type { StoredMatchStats } from '@/lib/rules';
import { FIXTURES, readFixture } from './helpers';
import { as, createUser } from './personas';

/**
 * MR4 checkpoint (SPEC_MONITORS_AND_RULES §4.2, §5–7): rule sets with versions, statuses from tiers, match
 * statistics, dry run and "apply current rules to this run".
 */
const tag = randomUUID().slice(0, 8);
const RULES = readFixture('examples/transaction-rules.yaml');
const expected = JSON.parse(readFixture('fixtures/expected-tiers.json')) as {
  runStatus: string;
  totals: { expected: number; review: number; extreme: number };
  checks: Record<string, { tierCounts: { expected: number; review: number; extreme: number } }>;
};
const EVERYTHING_EXPECTED = 'version: 1\nname: lenient\nrules:\n  - name: Everything\n    when: {}\n    tier: expected\n';

let buId = '';
let maintainer = '';
let reader = '';
let projectId = '';
let ruleSetId = '';
let monitorId = '';
let runId = '';

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', url = 'http://dvt.test/api') =>
  new Request(url, { method, headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (res: Response, status: number) => {
  expect(res.status, await res.clone().text()).toBe(status);
  return res.json();
};

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Rule sets ${tag}`, slug: `rule-sets-${tag}` } })).id;
  maintainer = await createUser(`Rules Maintainer ${tag}`);
  reader = await createUser(`Rules Reader ${tag}`);
  await prisma.buMembership.create({ data: { buId, userId: maintainer, role: 'MAINTAINER' } });
  const p = await json(
    await createProjectRoute(
      call(maintainer, {
        buId,
        name: `rule-sets-${tag}`,
        timezone: 'UTC',
        schedule: { type: 'MANUAL' },
        source: { connection: { ...FIXTURES.sourcePg, label: 'Fixture source' }, sqlFile: { fileName: 'source.sql', content: readFixture('fixtures/checks/source_checks.sql') } },
        target: { connection: { ...FIXTURES.targetPg, label: 'Fixture target' }, sqlFile: { fileName: 'target.sql', content: readFixture('fixtures/checks/target_checks.sql') } },
      }),
    ),
    201,
  );
  projectId = p.id;
  await prisma.buMembership.create({ data: { buId, userId: reader, role: 'READER' } });
  await prisma.projectAccess.create({ data: { projectId, userId: reader } });
}, 60_000);

afterAll(async () => {
  await prisma.run.updateMany({ where: { projectId }, data: { monitorId: null } });
  await prisma.project.deleteMany({ where: { id: projectId } });
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await prisma.user.deleteMany({ where: { id: { in: [maintainer, reader] } } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('rule sets (MR §4.2, §6.6)', () => {
  it('create: 422 with every YAML error, 409 on a taken name; Readers never see YAML', async () => {
    const bad = await json(await createRuleSetRoute(call(maintainer, { name: 'Broken', yaml: 'version: 1\nname: x\nrules:\n  - name: a\n    tier: match\n' }), ctx({ id: projectId })), 422);
    expect(bad.error.details.errors.length).toBeGreaterThan(0);
    const created = await json(await createRuleSetRoute(call(maintainer, { name: 'EOD rules', yaml: RULES, changeNote: 'First cut' }), ctx({ id: projectId })), 201);
    expect(created).toMatchObject({ version: 1 });
    ruleSetId = created.id;
    await json(await createRuleSetRoute(call(maintainer, { name: 'EOD rules', yaml: RULES }), ctx({ id: projectId })), 409);
    expect((await listRuleSetsRoute(call(reader), ctx({ id: projectId }))).status).toBe(403);
    expect((await getRuleSetRoute(call(reader), ctx({ id: ruleSetId }))).status).toBe(403);
    const list = await json(await listRuleSetsRoute(call(maintainer), ctx({ id: projectId })), 200);
    expect(list.ruleSets).toContainEqual(expect.objectContaining({ id: ruleSetId, name: 'EOD rules', version: 1, rules: expect.any(Number), usedBy: [] }));
    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'ruleSet.created', targetId: ruleSetId } });
    expect(ev.details).toMatchObject({ version: 1, changeNote: 'First cut' });
    expect(JSON.stringify(ev.details)).not.toContain('Row counts must match'); // never the YAML
  });

  it('validate (no save) answers errors and warnings', async () => {
    const ok = await json(await validateRoute(call(maintainer, { yaml: RULES })), 200);
    expect(ok).toMatchObject({ ok: true, errors: [] });
    const bad = await json(await validateRoute(call(maintainer, { yaml: 'nope: [' })), 200);
    expect(bad.ok).toBe(false);
    expect((await validateRoute(call(reader, { yaml: RULES }))).status).toBe(403);
  });

  it('a monitor using it runs with statuses from tiers (A3), the rule set version on every difference and match statistics', async () => {
    const def = await prisma.monitor.findFirstOrThrow({ where: { projectId, name: 'Default' } });
    const m = await json(
      await createMonitorRoute(
        call(maintainer, {
          name: 'End of day',
          sourceConnectionId: def.sourceConnectionId,
          targetConnectionId: def.targetConnectionId,
          querySetId: def.querySetId,
          ruleSetId,
          keepMatchedKeys: true,
          timezone: 'UTC',
        }),
        ctx({ id: projectId }),
      ),
      201,
    );
    monitorId = m.id;
    const started = await json(await monitorRunNowRoute(call(maintainer, {}), ctx({ id: monitorId })), 202);
    runId = started.runId;
    await executeRun(runId);
    const run = await prisma.run.findUniqueOrThrow({ where: { id: runId }, include: { results: { include: { matchedKeys: true } } } });
    expect(run).toMatchObject({ status: expected.runStatus, rawStatus: expected.runStatus, ruleSetVersion: 1, classificationVersion: 1, defectsTotal: 19 });
    for (const r of run.results) {
      // The answer key lists the checks with differences; the others are all Match.
      const c = expected.checks[r.checkName]?.tierCounts ?? { expected: 0, review: 0, extreme: 0 };
      expect(readTierCounts(r.tierCounts), r.checkName).toMatchObject(c);
      // Check status = worst tier.
      expect(r.status).toBe(c.extreme ? 'EXTREME' : c.review ? 'REVIEW' : c.expected ? 'EXPECTED' : 'PASS');
    }
    expect(await prisma.defect.count({ where: { checkResult: { runId }, ruleSetVersion: { not: 1 } } })).toBe(0);

    // §7.3: customers_full_compare is keyed; identical rows are Match and their keys were kept.
    const full = run.results.find((r) => r.checkName === 'customers_full_compare')!;
    const ms = full.columnStats as unknown as StoredMatchStats;
    expect(full.rowsCompared).toBeGreaterThan(0);
    expect(ms.rowsByTier.match).toBe(full.rowsIdentical);
    expect(ms.rowsByTier.extreme + ms.rowsByTier.review + ms.rowsByTier.expected).toBeGreaterThan(0);
    expect(ms.columns.map((c) => c.column)).toEqual(['first_name', 'last_name', 'email', 'balance']);
    expect(full.matchedKeys).toMatchObject({ keyColumns: ['customer_id'], truncated: false });
    expect((full.matchedKeys!.keys as unknown[]).length).toBe(full.rowsIdentical);

    const report = await json(await matchReportRoute(call(reader), ctx({ runId })), 200);
    expect(report.checks.find((c: { checkName: string }) => c.checkName === 'customers_full_compare')).toMatchObject({
      rowsCompared: full.rowsCompared,
      rowsIdentical: full.rowsIdentical,
      rowsByTier: ms.rowsByTier,
      matchedKeys: { kept: full.rowsIdentical, truncated: false, keyColumns: ['customer_id'] },
    });
    const csv = await matchedKeysRoute(call(reader, undefined, 'GET', `http://dvt.test/api/runs/${runId}/matched-keys.csv?check=${full.id}`), ctx({ runId }));
    expect(csv.status).toBe(200);
    const lines = (await csv.text()).trim().split('\r\n');
    expect(lines[0]).toBe('customer_id');
    expect(lines).toHaveLength(full.rowsIdentical! + 1);
    expect(await prisma.auditEvent.count({ where: { action: 'report.exported', targetId: runId } })).toBe(1);
  }, 120_000);

  it('update: a new YAML is a new version with its change note; context warnings name checks no monitor has; delete is blocked while used', async () => {
    const yaml2 = `${RULES}\n  - name: Ghost\n    when: { checks: [no_such_check] }\n    tier: review\n`;
    const r = await json(await putRuleSetRoute(call(maintainer, { yaml: yaml2, changeNote: 'Add ghost rule' }, 'PUT'), ctx({ id: ruleSetId })), 200);
    expect(r.version).toBe(2);
    expect(r.warnings.map((w: { message: string }) => w.message).join('\n')).toContain('no_such_check');
    // Same YAML again: no new version.
    expect((await json(await putRuleSetRoute(call(maintainer, { yaml: yaml2 }, 'PUT'), ctx({ id: ruleSetId })), 200)).version).toBe(2);
    const versions = (await json(await versionsRoute(call(maintainer), ctx({ id: ruleSetId })), 200)).versions;
    expect(versions.map((v: { version: number; changeNote: string | null }) => [v.version, v.changeNote])).toEqual([
      [2, 'Add ghost rule'],
      [1, 'First cut'],
    ]);
    expect(versions[0].author).toMatchObject({ id: maintainer });
    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'ruleSet.updated', targetId: ruleSetId } });
    expect(ev.details).toMatchObject({ changed: ['yaml'], version: { before: 1, after: 2 }, changeNote: 'Add ghost rule', monitorsAffected: 1 });
    // The past run keeps the version it used (§6.7).
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).ruleSetVersion).toBe(1);

    const del = await json(await deleteRuleSetRoute(call(maintainer, undefined, 'DELETE'), ctx({ id: ruleSetId })), 409);
    expect(del.error).toMatchObject({ code: 'RULE_SET_IN_USE' });
  });

  it('dry run: unsaved YAML re-classifies the stored differences, changes nothing and is audited', async () => {
    const before = await prisma.defect.findMany({ where: { checkResult: { runId } }, select: { id: true, tier: true }, orderBy: { id: 'asc' } });
    const r = await json(await dryRunRoute(call(maintainer, { yaml: EVERYTHING_EXPECTED, runId }), ctx({ id: ruleSetId })), 200);
    expect(r.before).toEqual(expected.totals);
    expect(r.after).toEqual({ expected: 19, review: 0, extreme: 0 });
    expect(r.changed).toBe(expected.totals.review + expected.totals.extreme + expected.totals.expected); // Expected ones change rule
    expect(r.examples.length).toBeLessThanOrEqual(50);
    expect(r.examples[0]).toMatchObject({ to: { tier: 'EXPECTED', ruleName: 'Everything' } });
    expect(await prisma.defect.findMany({ where: { checkResult: { runId } }, select: { id: true, tier: true }, orderBy: { id: 'asc' } })).toEqual(before);
    expect(await prisma.auditEvent.count({ where: { action: 'ruleSet.dryRun', targetId: ruleSetId } })).toBe(1);
    // A run of another project is not found through this rule set.
    const other = await prisma.run.create({ data: { projectId: (await prisma.project.findFirstOrThrow({ where: { id: { not: projectId } } })).id, trigger: 'MANUAL', status: 'PASSED', rawStatus: 'PASSED', snapshot: {}, startedAt: new Date() } });
    expect((await dryRunRoute(call(maintainer, { yaml: EVERYTHING_EXPECTED, runId: other.id }), ctx({ id: ruleSetId }))).status).toBe(404);
    await prisma.run.delete({ where: { id: other.id } });
  });

  it('"Apply current rules to this run": dry-run flag first, then a new classification version with statuses, counts and stats recomputed', async () => {
    await json(await putRuleSetRoute(call(maintainer, { yaml: EVERYTHING_EXPECTED, changeNote: 'Accept everything' }, 'PUT'), ctx({ id: ruleSetId })), 200);
    expect((await reclassifyRoute(call(reader, { dryRun: true }), ctx({ runId }))).status).toBe(403);

    const preview = await json(await reclassifyRoute(call(maintainer, { dryRun: true }), ctx({ runId })), 200);
    expect(preview).toMatchObject({ applied: false, after: { expected: 19, review: 0, extreme: 0 }, ruleSet: { name: 'EOD rules', version: 3 } });
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).classificationVersion).toBe(1);

    const applied = await json(await reclassifyRoute(call(maintainer, {}), ctx({ runId })), 200);
    expect(applied).toMatchObject({ applied: true, classificationVersion: 2, status: 'PASSED_WITH_EXCEPTIONS', rawStatus: 'PASSED_WITH_EXCEPTIONS' });
    const run = await prisma.run.findUniqueOrThrow({ where: { id: runId }, include: { results: true } });
    expect(run).toMatchObject({ status: 'PASSED_WITH_EXCEPTIONS', ruleSetVersion: 3, ruleSetName: 'lenient', classificationVersion: 2 });
    expect(await prisma.defect.count({ where: { checkResult: { runId }, NOT: { tier: 'EXPECTED', ruleName: 'Everything', ruleSetVersion: 3 } } })).toBe(0);
    for (const r of run.results.filter((x) => x.rawStatus !== 'ERROR')) {
      const c = readTierCounts(r.tierCounts)!;
      expect(c.raw.review + c.raw.extreme, r.checkName).toBe(0);
      expect(r.status).toBe(c.raw.expected ? 'EXPECTED' : 'PASS');
    }
    const full = run.results.find((r) => r.checkName === 'customers_full_compare')!;
    const ms = full.columnStats as unknown as StoredMatchStats;
    expect(ms.rowsByTier).toMatchObject({ review: 0, extreme: 0, match: full.rowsIdentical });
    expect(ms.columns.every((c) => c.review === 0 && c.extreme === 0)).toBe(true);
    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'run.reclassified', targetId: runId } });
    expect(ev).toMatchObject({ actorUserId: maintainer, buId });
    expect(ev.details).toMatchObject({ ruleSetVersion: { before: 1, after: 3 }, classificationVersion: 2, status: { before: expected.runStatus, after: 'PASSED_WITH_EXCEPTIONS' } });
  }, 60_000);

  it('editing the rule set of the project-synced Default monitor detaches it from the project form (D-119)', async () => {
    await json(await putProjectRuleSetRoute(call(maintainer, { yaml: RULES }, 'PUT'), ctx({ id: projectId })), 200);
    await syncProjectSchedules(projectId);
    const def = await prisma.monitor.findFirstOrThrow({ where: { projectId, name: 'Default' }, include: { ruleSet: true } });
    expect(def).toMatchObject({ syncFromProject: true, ruleSet: { name: 'transaction-rules' } });
    const r = await json(await putRuleSetRoute(call(maintainer, { yaml: RULES.replace('demo rule set', 'edited') }, 'PUT'), ctx({ id: def.ruleSetId! })), 200);
    expect(r.version).toBe(2);
    expect((await prisma.monitor.findUniqueOrThrow({ where: { id: def.id } })).syncFromProject).toBe(false);
    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'ruleSet.updated', targetId: def.ruleSetId! } });
    expect(ev.details).toMatchObject({ monitorsDetachedFromProjectForm: [def.id] });
  });
});
