import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as testConnectionRoute } from '@/app/api/connections/test/route';
import { GET as auditRoute } from '@/app/api/audit/route';
import { GET as auditCsvRoute } from '@/app/api/audit/export.csv/route';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { DELETE as deleteProjectRoute, PATCH as patchProjectRoute } from '@/app/api/projects/[id]/route';
import { POST as createConnectionRoute } from '@/app/api/projects/[id]/connections/route';
import { PUT as putConnectionRoute } from '@/app/api/connections/[id]/route';
import { POST as createQuerySetRoute } from '@/app/api/projects/[id]/query-sets/route';
import { PUT as putQuerySetRoute } from '@/app/api/query-sets/[id]/route';
import { POST as createMonitorRoute } from '@/app/api/projects/[id]/monitors/route';
import { POST as runNowRoute } from '@/app/api/projects/[id]/runs/route';
import { GET as csvRoute } from '@/app/api/runs/[runId]/defects.csv/route';
import { GET as jsonRoute } from '@/app/api/runs/[runId]/report.json/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { deleteExpiredRuns, purgeAuditEvents } from '@/lib/jobs/maintenance';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { executeRun } from '@/lib/runs/execute-run';
import { FIXTURES, readFixture } from './helpers';
import { as, createUser } from './personas';

/**
 * P2.5 checkpoint: each audited action writes exactly one event, with the acting user (or the
 * system) and the right BU, and no secret appears in any event.
 */
const tag = randomUUID().slice(0, 8);
const SOURCE_SQL = readFixture('fixtures/checks/source_checks.sql');
const TARGET_SQL = readFixture('fixtures/checks/target_checks.sql');
const TYPED_SECRET = `Typed-Audit-Secret-${tag}`;

let buId = '';
let buSlug = '';
let maintainer = '';
let owner = '';
let projectId = '';
let sourceId = '';
let targetId = '';
let querySetId = '';
const requestIds: string[] = [];

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });

/** A request as `userId` with its own request ID, so its audit events can be found exactly. */
function req(userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', url = 'http://dvt.test/api') {
  const requestId = `audit-test-${randomUUID()}`;
  requestIds.push(requestId);
  const headers = as(userId, { 'x-request-id': requestId, 'user-agent': 'audit-test', 'x-forwarded-for': '203.0.113.7', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) });
  return { request: new Request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), requestId };
}

async function eventsFor(requestId: string) {
  return prisma.auditEvent.findMany({ where: { requestId }, orderBy: { occurredAt: 'asc' } });
}

/** Exactly one event for the request, with this action, the acting user and the test BU. */
async function expectOne(requestId: string, action: string, userId = maintainer) {
  const events = await eventsFor(requestId);
  expect(events.map((e) => e.action)).toEqual([action]);
  const [e] = events;
  expect(e).toMatchObject({ actorType: 'USER', actorUserId: userId, buId, ip: '203.0.113.7', userAgent: 'audit-test' });
  expect(e.actorLabel).toContain('@example.test');
  return e;
}

beforeAll(async () => {
  const bu = await prisma.businessUnit.create({ data: { name: `Audit ${tag}`, slug: `audit-${tag}` } });
  buId = bu.id;
  buSlug = bu.slug;
  maintainer = await createUser(`Audit Maintainer ${tag}`);
  owner = await createUser(`Audit Owner ${tag}`);
  await prisma.buMembership.createMany({
    data: [
      { buId, userId: maintainer, role: 'MAINTAINER' },
      { buId, userId: owner, role: 'OWNER' },
    ],
  });
});

afterAll(async () => {
  const projects = await prisma.project.findMany({ where: { buId }, select: { id: true } });
  await prisma.project.deleteMany({ where: { buId } });
  for (const p of projects) await syncProjectSchedules(p.id).catch(() => undefined);
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await prisma.user.deleteMany({ where: { id: { in: [maintainer, owner] } } });
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('audit events (P2 §6)', () => {
  it('project.created', async () => {
    const { request, requestId } = req(maintainer, { buId, name: `audit-project-${tag}`, timezone: 'UTC' });
    const res = await createProjectRoute(request);
    expect(res.status, await res.clone().text()).toBe(201);
    projectId = (await res.json()).id;
    const e = await expectOne(requestId, 'project.created');
    expect(e).toMatchObject({ targetType: 'project', targetId: projectId, targetLabel: `audit-project-${tag}` });
  });

  it('project.updated carries a field-level diff; a no-op writes nothing', async () => {
    const a = req(maintainer, { description: 'audited' }, 'PATCH');
    expect((await patchProjectRoute(a.request, ctx({ id: projectId }))).status).toBe(200);
    const e = await expectOne(a.requestId, 'project.updated');
    expect(e.details).toEqual({ description: { before: null, after: 'audited' } });

    const c = req(maintainer, { description: 'audited' }, 'PATCH');
    expect((await patchProjectRoute(c.request, ctx({ id: projectId }))).status).toBe(200);
    expect(await eventsFor(c.requestId)).toEqual([]);
  });

  it('connection.created lists secrets by column only; connection.updated shows them only as "changed"', async () => {
    for (const [name, conn] of [['Src', FIXTURES.sourcePg], ['Tgt', FIXTURES.targetPg]] as const) {
      const { request, requestId } = req(maintainer, { name, connection: { ...conn, label: name } });
      const res = await createConnectionRoute(request, ctx({ id: projectId }));
      expect(res.status, await res.clone().text()).toBe(201);
      const id = (await res.json()).id;
      if (name === 'Src') sourceId = id;
      else targetId = id;
      expect((await expectOne(requestId, 'connection.created')).details).toMatchObject({ name, secrets: ['passwordEnc'] });
    }

    const { request, requestId } = req(maintainer, { name: 'Tgt', connection: { ...FIXTURES.targetPg, label: 'Tgt 2', password: TYPED_SECRET } }, 'PUT');
    expect((await putConnectionRoute(request, ctx({ id: targetId }))).status).toBe(200);
    const e = await expectOne(requestId, 'connection.updated');
    expect(e.details).toMatchObject({ changes: { label: { before: 'Tgt', after: 'Tgt 2' }, passwordEnc: 'changed' } });

    // Put the real password back for the run below.
    const back = req(maintainer, { name: 'Tgt', connection: { ...FIXTURES.targetPg, label: 'Tgt 2' } }, 'PUT');
    expect((await putConnectionRoute(back.request, ctx({ id: targetId }))).status).toBe(200);
  });

  it('querySet.created and querySet.updated (a new version per file change), monitor.created', async () => {
    const qs = req(maintainer, { name: 'Default', sourceFile: { fileName: 'source.sql', content: SOURCE_SQL }, targetFile: { fileName: 'target.sql', content: SOURCE_SQL } });
    const res = await createQuerySetRoute(qs.request, ctx({ id: projectId }));
    expect(res.status, await res.clone().text()).toBe(201);
    querySetId = (await res.json()).id;
    await expectOne(qs.requestId, 'querySet.created');

    const up = req(maintainer, { targetFile: { fileName: 'target-v2.sql', content: TARGET_SQL } }, 'PUT');
    expect((await putQuerySetRoute(up.request, ctx({ id: querySetId }))).status).toBe(200);
    const e = await expectOne(up.requestId, 'querySet.updated');
    expect(e.details).toMatchObject({ changed: ['targetFile'], version: 2 });
    expect(JSON.stringify(e.details)).not.toContain('SELECT');

    const m = req(maintainer, { name: 'Default', sourceConnectionId: sourceId, targetConnectionId: targetId, querySetId, timezone: 'UTC' });
    const created = await createMonitorRoute(m.request, ctx({ id: projectId }));
    expect(created.status, await created.clone().text()).toBe(201);
    await expectOne(m.requestId, 'monitor.created');
  });

  it('connection.tested, for a saved and an unsaved connection', async () => {
    const saved = req(maintainer, { connectionId: sourceId, connection: { ...FIXTURES.sourcePg, password: null } });
    expect((await testConnectionRoute(saved.request)).status).toBe(200);
    expect((await expectOne(saved.requestId, 'connection.tested')).details).toMatchObject({ engine: 'POSTGRES', ok: true });

    const unsaved = req(maintainer, { buId, connection: { ...FIXTURES.sourcePg, password: TYPED_SECRET } });
    expect((await testConnectionRoute(unsaved.request)).status).toBe(200);
    expect((await expectOne(unsaved.requestId, 'connection.tested')).details).toMatchObject({ ok: false });
  });

  it('run.started by the user, run.completed by the system, report.exported per export', async () => {
    const run = req(maintainer, undefined, 'POST');
    const res = await runNowRoute(run.request, ctx({ id: projectId }));
    expect(res.status, await res.clone().text()).toBe(202);
    const { runId } = await res.json();
    const started = await expectOne(run.requestId, 'run.started');
    expect(started).toMatchObject({ targetType: 'run', targetId: runId });
    expect((await prisma.run.findUniqueOrThrow({ where: { id: runId } })).triggeredByUserId).toBe(maintainer);

    await executeRun(runId);
    const completed = await prisma.auditEvent.findMany({ where: { action: 'run.completed', targetId: runId } });
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ actorType: 'SYSTEM', actorUserId: null, actorLabel: 'system', buId });

    for (const [route, format] of [
      [csvRoute, 'csv'],
      [jsonRoute, 'json'],
    ] as const) {
      const ex = req(maintainer);
      const r = await route(ex.request, ctx({ runId }));
      expect(r.status).toBe(200);
      await r.text();
      expect((await expectOne(ex.requestId, 'report.exported')).details).toEqual({ format });
    }
  }, 120_000);

  it('audit.exported, and the BU audit API lists only this BU', async () => {
    const list = req(owner, undefined, 'GET', `http://dvt.test/api/audit?bu=${buSlug}`);
    const body = await (await auditRoute(list.request)).json();
    expect(body.total).toBeGreaterThan(5);
    expect(body.events.every((e: { buId: string }) => e.buId === buId)).toBe(true);
    expect(await eventsFor(list.requestId)).toEqual([]); // reading is not audited

    const exp = req(owner, undefined, 'GET', `http://dvt.test/api/audit/export.csv?bu=${buSlug}&action=project.created`);
    const res = await auditCsvRoute(exp.request);
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv.trim().split('\r\n')).toHaveLength(2); // header + the one project.created
    expect((await expectOne(exp.requestId, 'audit.exported', owner)).details).toEqual({ filters: { bu: buSlug, action: 'project.created' } });
  });

  it('project.deleted', async () => {
    const { request, requestId } = req(maintainer, undefined, 'DELETE');
    expect((await deleteProjectRoute(request, ctx({ id: projectId }))).status).toBe(204);
    expect(await expectOne(requestId, 'project.deleted')).toMatchObject({ targetId: projectId });
  });

  it('retention: report.purged per BU and one audit.purged summary', async () => {
    const p = await prisma.project.create({ data: { buId, name: `audit-retention-${tag}` } });
    const old = new Date(Date.now() - 400 * 86_400_000);
    await prisma.run.createMany({
      data: [1, 2].map(() => ({ projectId: p.id, trigger: 'SCHEDULED' as const, status: 'PASSED' as const, rawStatus: 'PASSED' as const, snapshot: {}, startedAt: old, finishedAt: old })),
    });
    expect(await deleteExpiredRuns()).toBeGreaterThanOrEqual(2);
    const purged = await prisma.auditEvent.findMany({ where: { action: 'report.purged', buId, occurredAt: { gte: new Date(Date.now() - 60_000) } } });
    expect(purged).toHaveLength(1);
    expect(purged[0]).toMatchObject({ actorType: 'SYSTEM', details: { count: 2, reason: 'run retention' } });

    await prisma.auditEvent.create({ data: { actorType: 'SYSTEM', actorLabel: 'system', action: 'test.old', buId, occurredAt: old } });
    expect(await purgeAuditEvents()).toBeGreaterThanOrEqual(1);
    expect(await prisma.auditEvent.count({ where: { action: 'test.old', buId } })).toBe(0);
    const summary = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'audit.purged' }, orderBy: { occurredAt: 'desc' } });
    expect(summary).toMatchObject({ actorType: 'SYSTEM', buId: null });
  });

  it('no secret appears in any event written by these tests', async () => {
    const events = await prisma.auditEvent.findMany({ where: { OR: [{ buId }, { requestId: { in: requestIds } }] } });
    expect(events.length).toBeGreaterThan(10);
    const text = JSON.stringify(events);
    for (const secret of [TYPED_SECRET, FIXTURES.sourcePg.password, FIXTURES.targetPg.password, process.env.DVT_ENCRYPTION_KEY!]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toMatch(/v1:[A-Za-z0-9+/=]{16,}/); // no ciphertext either
  });
});
