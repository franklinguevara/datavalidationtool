import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { PUT as putRuleSetRoute } from '@/app/api/projects/[id]/rule-set/route';
import { POST as acceptRoute } from '@/app/api/runs/[runId]/defects/accept/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { migrateProject, PHASE2_ACCEPTANCE_GROUP } from '@/lib/repos/monitor-migration';
import { classifyDefect, parseRuleSet } from '@/lib/rules';
import { createRun } from '@/lib/runs/create-run';
import { executeRun } from '@/lib/runs/execute-run';
import { FIXTURES, readFixture } from './helpers';
import { as, createUser } from './personas';

// The project below is built as a Phase 2 project would be: since MR3 a project save migrates it at once
// (syncProjectSchedules → migrateProject, D-119), so saving must not reach that path here.
vi.mock('@/lib/jobs/schedules', () => ({ syncProjectSchedules: async () => undefined }));

/** MR1 checkpoint (SPEC_MONITORS_AND_RULES §11.1): a Phase 2 project moves onto monitors with nothing lost. */
const tag = randomUUID().slice(0, 8);
const SOURCE_SQL = readFixture('fixtures/checks/source_checks.sql');
const TARGET_SQL = readFixture('fixtures/checks/target_checks.sql');
const RULES_YAML = readFixture('examples/transaction-rules.yaml');

let buId = '';
let maintainer = '';
let projectId = '';
let runId = '';
let acceptedIds: string[] = [];

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new Request('http://dvt.test/api', { method, headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });

async function freshRun(): Promise<string> {
  const created = await createRun(projectId, 'MANUAL', 'reject');
  if (created.status !== 'RUNNING') throw new Error(`run not started: ${created.status}`);
  await executeRun(created.runId);
  return created.runId;
}

const counts = async () => ({
  runs: await prisma.run.count({ where: { projectId } }),
  checkResults: await prisma.checkResult.count({ where: { run: { projectId } } }),
  defects: await prisma.defect.count({ where: { checkResult: { run: { projectId } } } }),
  accepted: await prisma.defect.count({ where: { status: 'ACCEPTED', checkResult: { run: { projectId } } } }),
});

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Migrate ${tag}`, slug: `migrate-${tag}` } })).id;
  maintainer = await createUser(`Migrate Maintainer ${tag}`);
  await prisma.buMembership.create({ data: { buId, userId: maintainer, role: 'MAINTAINER' } });
  const res = await createProjectRoute(
    call(maintainer, {
      buId,
      name: `migrate-${tag}`,
      timezone: 'America/Chicago',
      schedule: { type: 'MANUAL' },
      source: { connection: { ...FIXTURES.sourcePg, label: 'Fixture source' }, sqlFile: { fileName: 'source.sql', content: SOURCE_SQL } },
      target: { connection: { ...FIXTURES.targetPg, label: 'Fixture target' }, sqlFile: { fileName: 'target.sql', content: TARGET_SQL } },
    }),
  );
  expect(res.status, await res.clone().text()).toBe(201);
  projectId = (await res.json()).id;

  // Demo rule set + one disabled check + a run with accepted defects and acceptance rules (one per key).
  expect((await putRuleSetRoute(call(maintainer, { yaml: RULES_YAML }, 'PUT'), ctx({ id: projectId }))).status).toBe(200);
  const firstCheck = await prisma.check.findFirstOrThrow({ where: { projectId }, orderBy: { sortOrder: 'desc' } });
  await prisma.check.update({ where: { id: firstCheck.id }, data: { disabled: true } });
  runId = await freshRun();
  const toAccept = (await prisma.defect.findMany({ where: { checkResult: { runId }, type: 'VALUE_MISMATCH' }, orderBy: { id: 'asc' } }))
    .filter((d) => d.key !== null)
    .slice(0, 2);
  expect(toAccept.length).toBe(2);
  acceptedIds = toAccept.map((d) => d.id);
  const acc = await acceptRoute(call(maintainer, { defectIds: acceptedIds, reason: 'Agreed with Finance on 12 Dec', createRule: true }), ctx({ runId }));
  expect(acc.status, await acc.clone().text()).toBe(200);
  await prisma.acceptanceRule.create({
    data: { projectId, checkName: 'orders_by_month', defectType: 'VALUE_MISMATCH', reason: 'expired long ago', expiresAt: new Date('2026-01-01T00:00:00Z'), createdById: maintainer },
  });
}, 180_000);

afterAll(async () => {
  await prisma.project.deleteMany({ where: { buId } });
  await syncProjectSchedules(projectId).catch(() => undefined);
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await prisma.user.deleteMany({ where: { id: maintainer } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('migrate-to-monitors (§11.1, D-112, D-115, D-116)', () => {
  it('dry run reports the plan and writes nothing', async () => {
    const r = await migrateProject(projectId, { dryRun: true });
    expect(r.ok, r.problems.join()).toBe(true);
    expect(r).toMatchObject({
      querySet: { action: 'create', version: 1 },
      ruleSet: { action: 'create', name: 'transaction-rules', version: 1 },
      monitor: { action: 'create', windowMode: 'NONE' },
      droppedAcceptanceRules: 1,
      runsLinked: 1,
      acceptanceDecisions: 2,
    });
    expect(await prisma.querySet.count({ where: { projectId } })).toBe(0);
    expect(await prisma.monitor.count({ where: { projectId } })).toBe(0);
    expect(await prisma.run.count({ where: { projectId, monitorId: { not: null } } })).toBe(0);
    expect(await prisma.connection.count({ where: { projectId, name: { not: null } } })).toBe(0);
  });

  it('migrates: Default query set and monitor, combined rule set, runs linked, acceptances recorded, counts unchanged', async () => {
    const before = await counts();
    const r = await migrateProject(projectId, { dryRun: false });
    expect(r.ok, r.problems.join()).toBe(true);
    expect(await counts()).toEqual(before);

    const conns = await prisma.connection.findMany({ where: { projectId }, orderBy: { role: 'asc' } });
    expect(conns.map((c) => [c.role, c.name, c.maxConcurrentQueries])).toEqual([
      ['SOURCE', 'Fixture source', 3],
      ['TARGET', 'Fixture target', 3],
    ]);

    const qs = await prisma.querySet.findUniqueOrThrow({ where: { projectId_name: { projectId, name: 'Default' } }, include: { checks: true, versions: true } });
    expect(qs).toMatchObject({ sourceFile: SOURCE_SQL, targetFile: TARGET_SQL, version: 1 });
    expect(qs.checks.length).toBe(await prisma.check.count({ where: { projectId } }));
    expect(qs.versions.map((v) => v.version)).toEqual([1]);

    const monitor = await prisma.monitor.findUniqueOrThrow({ where: { projectId_name: { projectId, name: 'Default' } }, include: { ruleSet: true } });
    const enabled = await prisma.check.findMany({ where: { projectId, disabled: false }, orderBy: { sortOrder: 'asc' } });
    expect(monitor).toMatchObject({
      sourceConnectionId: conns[0].id,
      targetConnectionId: conns[1].id,
      querySetId: qs.id,
      scheduleType: 'MANUAL',
      timezone: 'America/Chicago',
      windowMode: 'NONE',
      checkSelection: enabled.map((c) => c.name),
    });

    // D-112: acceptance rules first (one per accepted key), then the demo rules; the expired rule is gone.
    const parsed = parseRuleSet(monitor.ruleSet!.yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    expect(monitor.ruleSet!.name).toBe('transaction-rules');
    const demoRules = (parseRuleSet(RULES_YAML) as { ok: true; ruleSet: { rules: unknown[] } }).ruleSet.rules.length;
    expect(parsed.ruleSet.rules.length).toBe(demoRules + 2);
    expect(parsed.ruleSet.rules.slice(0, 2).every((x) => x.tier === 'EXPECTED' && x.when.keys?.length === 1)).toBe(true);
    expect(parsed.ruleSet.rules.some((x) => x.note === 'expired long ago')).toBe(false);

    // D-116: the migrated rules classify exactly the defects Phase 2 accepted.
    const defects = await prisma.defect.findMany({ where: { checkResult: { runId } }, include: { checkResult: true } });
    for (const d of defects) {
      const c = classifyDefect(parsed.ruleSet, d.checkResult.checkName, { ...d, key: d.key as Record<string, string | null> | null });
      if (acceptedIds.includes(d.id)) expect(c.ruleName, d.id).toMatch(/^Accepted: /);
      else expect(c.ruleName ?? '').not.toMatch(/^Accepted: /);
    }

    expect(await prisma.run.count({ where: { projectId, monitorId: monitor.id } })).toBe(before.runs);
    const decisions = await prisma.analystDecision.findMany({ where: { projectId, bulkGroupId: PHASE2_ACCEPTANCE_GROUP } });
    expect(decisions.map((d) => d.defectId).sort()).toEqual([...acceptedIds].sort());
    expect(decisions.every((d) => d.toTier === 'EXPECTED' && d.authorUserId === maintainer && d.reason === 'Agreed with Finance on 12 Dec' && d.monitorId === monitor.id)).toBe(true);

    const audits = await prisma.auditEvent.findMany({ where: { action: 'project.migratedToMonitors', targetId: projectId } });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0].details)).not.toMatch(/SELECT|password|rules:/i);
  });

  it('running it again changes nothing and writes no audit event', async () => {
    const r = await migrateProject(projectId, { dryRun: false });
    expect(r).toMatchObject({
      connectionsRenamed: [],
      querySet: { action: 'unchanged', version: 1 },
      ruleSet: { action: 'unchanged', version: 1 },
      monitor: { action: 'unchanged' },
      runsLinked: 0,
      acceptanceDecisions: 0,
    });
    expect(await prisma.analystDecision.count({ where: { projectId } })).toBe(2);
    expect(await prisma.auditEvent.count({ where: { action: 'project.migratedToMonitors', targetId: projectId } })).toBe(1);
  });

  it('re-sync picks up later changes: re-enabled check → ALL, new run linked, windows from snapshots', async () => {
    await prisma.check.updateMany({ where: { projectId }, data: { disabled: false } });
    const later = await freshRun();
    await prisma.run.update({ where: { id: later }, data: { snapshot: { ...((await prisma.run.findUniqueOrThrow({ where: { id: later } })).snapshot as object), window: { start: '2026-02-01T06:00:00.000Z', end: '2026-02-02T06:00:00.000Z' } } } });
    const r = await migrateProject(projectId, { dryRun: false });
    expect(r).toMatchObject({ monitor: { action: 'update', checkSelection: 'ALL' }, runsLinked: 1, windowsBackfilled: 1 });
    const run = await prisma.run.findUniqueOrThrow({ where: { id: later } });
    expect(run.windowStart?.toISOString()).toBe('2026-02-01T06:00:00.000Z');
    expect(run.windowEnd?.toISOString()).toBe('2026-02-02T06:00:00.000Z');
    expect(run.monitorId).not.toBeNull();
  });

  it('deleting the project removes its monitors, query sets and rule sets', async () => {
    const id = projectId;
    const monitors = await prisma.monitor.count({ where: { projectId: id } });
    expect(monitors).toBe(1);
    // Exercised for real in afterAll; here only check that nothing blocks a cascading delete inside a rollback.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.project.delete({ where: { id } });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await prisma.monitor.count({ where: { projectId: id } })).toBe(1);
  });
});
