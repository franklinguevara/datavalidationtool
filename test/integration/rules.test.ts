import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { GET as getRuleSetRoute, PUT as putRuleSetRoute } from '@/app/api/projects/[id]/rule-set/route';
import { GET as defectsRoute } from '@/app/api/runs/[runId]/checks/[checkResultId]/defects/route';
import { POST as acceptRoute } from '@/app/api/runs/[runId]/defects/accept/route';
import { POST as unacceptRoute } from '@/app/api/runs/[runId]/defects/unaccept/route';
import { GET as csvRoute } from '@/app/api/runs/[runId]/defects.csv/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { getRun } from '@/lib/repos/projects';
import { createRun } from '@/lib/runs/create-run';
import { executeRun } from '@/lib/runs/execute-run';
import { FIXTURES, readFixture } from './helpers';
import { as, createUser } from './personas';

/** Rules demo: a project rule set classifies every defect of a run (SPEC_MONITORS_AND_RULES §5–7). */
const tag = randomUUID().slice(0, 8);
const SOURCE_SQL = readFixture('fixtures/checks/source_checks.sql');
const TARGET_SQL = readFixture('fixtures/checks/target_checks.sql');
const RULES_YAML = readFixture('examples/transaction-rules.yaml');
const expected = JSON.parse(readFixture('fixtures/expected-tiers.json'));

let buId = '';
let maintainer = '';
let reader = '';
let projectId = '';
let runId = '';

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', url = 'http://dvt.test/api') =>
  new Request(url, { method, headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });

async function freshRun(): Promise<string> {
  const created = await createRun(projectId, 'MANUAL', 'reject');
  if (created.status !== 'RUNNING') throw new Error(`run not started: ${created.status}`);
  await executeRun(created.runId);
  return created.runId;
}
const putRuleSet = (yaml: string, userId = maintainer) => putRuleSetRoute(call(userId, { yaml }, 'PUT'), ctx({ id: projectId }));
const checkResult = (id: string, name: string) => prisma.checkResult.findFirstOrThrow({ where: { runId: id, checkName: name } });

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Rules ${tag}`, slug: `rules-${tag}` } })).id;
  maintainer = await createUser(`Rules Maintainer ${tag}`);
  reader = await createUser(`Rules Reader ${tag}`);
  await prisma.buMembership.createMany({
    data: [
      { buId, userId: maintainer, role: 'MAINTAINER' },
      { buId, userId: reader, role: 'READER' },
    ],
  });
  const res = await createProjectRoute(
    call(maintainer, {
      buId,
      name: `rules-${tag}`,
      timezone: 'UTC',
      schedule: { type: 'MANUAL' },
      source: { connection: { ...FIXTURES.sourcePg, label: 'Src' }, sqlFile: { fileName: 'source.sql', content: SOURCE_SQL } },
      target: { connection: { ...FIXTURES.targetPg, label: 'Tgt' }, sqlFile: { fileName: 'target.sql', content: TARGET_SQL } },
    }),
  );
  expect(res.status, await res.clone().text()).toBe(201);
  projectId = (await res.json()).id;
  await prisma.projectAccess.create({ data: { projectId, userId: reader } });
}, 120_000);

afterAll(async () => {
  await prisma.project.deleteMany({ where: { buId } });
  await syncProjectSchedules(projectId).catch(() => undefined);
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await prisma.user.deleteMany({ where: { id: { in: [maintainer, reader] } } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('rule set storage (PUT/GET /api/projects/:id/rule-set)', () => {
  it('starts empty', async () => {
    const res = await getRuleSetRoute(call(maintainer), ctx({ id: projectId }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ yaml: null, updatedAt: null, updatedBy: null });
  });

  it('rejects invalid YAML with 422 and stores nothing', async () => {
    const res = await putRuleSet('version: 1\nname: broken\nrules:\n  - name: x\n    tier: match\n');
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION');
    expect(body.error.details.errors.length).toBeGreaterThan(0);
    expect(Array.isArray(body.error.details.warnings)).toBe(true);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).ruleSetYaml).toBeNull();
  });

  it('Report Readers can neither read nor save the YAML (403)', async () => {
    expect((await getRuleSetRoute(call(reader), ctx({ id: projectId }))).status).toBe(403);
    expect((await putRuleSet(RULES_YAML, reader)).status).toBe(403);
  });

  it('saves a valid rule set and audits it without the YAML text', async () => {
    const res = await putRuleSet(RULES_YAML);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ yaml: RULES_YAML, updatedBy: { id: maintainer } });
    expect(Array.isArray(body.warnings)).toBe(true);
    expect(typeof body.updatedAt).toBe('string');
    const events = await prisma.auditEvent.findMany({ where: { action: 'ruleSet.updated', targetId: projectId } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorUserId: maintainer, buId });
    expect(events[0].details).toMatchObject({ ruleSetName: 'transaction-rules' });
    expect(JSON.stringify(events[0].details)).not.toContain('Missing customer');
    const got = await getRuleSetRoute(call(maintainer), ctx({ id: projectId }));
    expect((await got.json()).yaml).toBe(RULES_YAML);
  });
});

describe('a run with the rule set (fixtures/expected-tiers.json)', () => {
  beforeAll(async () => {
    runId = await freshRun();
  }, 120_000);

  it('stores tier counts per check, the run tier status and the rule set name', async () => {
    const run = await prisma.run.findUniqueOrThrow({ where: { id: runId }, include: { results: true } });
    expect(run).toMatchObject({ status: 'FAILED', tierStatus: expected.tierStatus, ruleSetName: expected.ruleSetName, defectsTotal: 19 });
    for (const [name, want] of Object.entries<{ tierCounts: Record<string, number> }>(expected.checks)) {
      const r = run.results.find((x) => x.checkName === name)!;
      expect(r.tierCounts, name).toEqual({ ...want.tierCounts, raw: want.tierCounts });
    }
  });

  it('stores tier and rule name on every defect', async () => {
    for (const [name, want] of Object.entries<{ defects?: { type: string; column: string | null; tier: string; ruleName: string | null }[]; ruleName?: string }>(expected.checks)) {
      const cr = await checkResult(runId, name);
      const defects = await prisma.defect.findMany({ where: { checkResultId: cr.id }, select: { type: true, column: true, tier: true, ruleName: true } });
      if (want.defects) {
        const key = (d: { type: string; column: string | null; tier: string | null; ruleName: string | null }) => `${d.type}|${d.column}|${d.tier}|${d.ruleName}`;
        expect(defects.map(key).sort(), name).toEqual(want.defects.map(key).sort());
      } else {
        expect(defects.every((d) => d.ruleName === want.ruleName && d.tier === 'REVIEW'), name).toBe(true);
      }
    }
  });

  it('exposes tiers to the report and filters defects by effective tier', async () => {
    const report = await getRun(runId);
    expect(report).toMatchObject({ tierStatus: 'FAILED', ruleSetName: 'transaction-rules' });
    const cr = await checkResult(runId, 'customers_full_compare');
    const url = (q: string) => `http://dvt.test/api/runs/${runId}/checks/${cr.id}/defects${q}`;
    // Report Readers see tiers and rule names (report:read).
    const all = await defectsRoute(call(reader, undefined, 'GET', url('')), ctx({ runId, checkResultId: cr.id }));
    expect(all.status).toBe(200);
    const body = await all.json();
    expect(body.total).toBe(5);
    expect(body.defects[0]).toHaveProperty('tier');
    expect(body.defects[0]).toHaveProperty('ruleName');
    expect(body.defects[0]).toHaveProperty('effectiveTier');
    const extreme = await (await defectsRoute(call(reader, undefined, 'GET', url('?tier=EXTREME')), ctx({ runId, checkResultId: cr.id }))).json();
    expect(extreme.total).toBe(2);
    const two = await (await defectsRoute(call(reader, undefined, 'GET', url('?tier=EXPECTED&tier=review')), ctx({ runId, checkResultId: cr.id }))).json();
    expect(two.total).toBe(3);
    expect((await defectsRoute(call(reader, undefined, 'GET', url('?tier=MATCH')), ctx({ runId, checkResultId: cr.id }))).status).toBe(400);
  });

  it('exports tier and rule columns in the CSV', async () => {
    const res = await csvRoute(call(maintainer), ctx({ runId }));
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv.split('\r\n')[0]).toMatch(/,difference,tier,rule$/);
    expect(csv).toContain(',EXTREME,Missing customer');
    expect(csv).toContain(',EXPECTED,Balance within tolerance');
  });

  it('accepting a defect moves it to Expected and recomputes counts and the run tier status', async () => {
    const cr = await checkResult(runId, 'orders_by_month');
    const res = await acceptRoute(call(maintainer, { checkResultId: cr.id, type: 'VALUE_MISMATCH', reason: 'March order 12 is migrated in wave 2' }), ctx({ runId }));
    expect(res.status, await res.clone().text()).toBe(200);
    const raw = expected.checks.orders_by_month.tierCounts;
    expect((await checkResult(runId, 'orders_by_month')).tierCounts).toEqual({ expected: 2, review: 0, extreme: 0, raw });
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).tierStatus).toBe('FAILED'); // other Extremes remain

    // Accept every remaining Extreme and Review: the run becomes "Passed with exceptions".
    const open = await prisma.defect.findMany({ where: { checkResult: { runId }, status: 'OPEN', tier: { in: ['EXTREME', 'REVIEW'] } }, select: { id: true } });
    const all = await acceptRoute(call(maintainer, { defectIds: open.map((d) => d.id), reason: 'Demo: accepted for the walkthrough' }), ctx({ runId }));
    expect(all.status).toBe(200);
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).tierStatus).toBe('PASSED_WITH_EXCEPTIONS');

    const un = await unacceptRoute(call(maintainer, { checkResultId: cr.id, type: 'VALUE_MISMATCH' }), ctx({ runId }));
    expect(un.status).toBe(200);
    expect((await checkResult(runId, 'orders_by_month')).tierCounts).toEqual({ ...raw, raw });
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).tierStatus).toBe('FAILED');
  });

  it('removing the rule set (empty YAML) is audited; the next run is all Review (A2)', async () => {
    const res = await putRuleSet('   ');
    expect(res.status).toBe(200);
    expect((await res.json()).yaml).toBeNull();
    expect(await prisma.auditEvent.count({ where: { action: 'ruleSet.deleted', targetId: projectId } })).toBe(1);
    const next = await freshRun();
    const run = await prisma.run.findUniqueOrThrow({ where: { id: next } });
    expect(run).toMatchObject({ tierStatus: 'NEEDS_REVIEW', ruleSetName: null });
    const defects = await prisma.defect.findMany({ where: { checkResult: { runId: next } }, select: { tier: true, ruleName: true } });
    expect(defects.length).toBe(19);
    expect(defects.every((d) => d.tier === 'REVIEW' && d.ruleName === null)).toBe(true);
  }, 120_000);
});
