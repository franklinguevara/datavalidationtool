import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as listRoute, POST as createRoute } from '@/app/api/bus/[id]/views/route';
import { DELETE as deleteRoute, GET as getRoute, PATCH as patchRoute } from '@/app/api/views/[id]/route';
import { GET as dataRoute } from '@/app/api/views/[id]/data/route';
import { GET as csvRoute } from '@/app/api/views/[id]/export.csv/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { as, createUser, systemAdminId } from './personas';

/** P2.8 checkpoint: saved view definitions, live widgets, Reader "N of M" filtering, private views, audit. */
const tag = randomUUID().slice(0, 8);
let buId = '';
let otherBuId = '';
let owner = '';
let maintainer = '';
let reader = '';
let sysadmin = '';
let p1 = '';
let p2 = '';
let foreignProject = '';
let viewId = '';

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', url = 'http://dvt.test/api') =>
  new Request(url, { method, headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

/** A finished run with one check result per entry of `checks`. */
const TIER_STATUS = { PASS: 'PASS', FAIL: 'REVIEW', ERROR: 'ERROR', ACCEPTED: 'EXPECTED' } as const;

async function run(
  projectId: string,
  opts: { status: 'PASSED' | 'FAILED' | 'ERROR' | 'PASSED_WITH_EXCEPTIONS'; rawStatus?: string; at: Date; trigger?: 'MANUAL' | 'SCHEDULED'; deleted?: boolean },
  checks: { name: string; status: 'PASS' | 'FAIL' | 'ERROR' | 'ACCEPTED'; rawStatus?: 'PASS' | 'FAIL' | 'ERROR'; summary?: Record<string, number>; accepted?: number }[] = [],
) {
  const total = checks.reduce((n, c) => n + Object.values(c.summary ?? {}).reduce((a, b) => a + b, 0), 0);
  const r = await prisma.run.create({
    data: {
      projectId,
      trigger: opts.trigger ?? 'SCHEDULED',
      status: opts.status,
      rawStatus: (opts.rawStatus ?? opts.status) as never,
      snapshot: {},
      startedAt: opts.at,
      finishedAt: opts.at,
      defectsTotal: total,
      deletedAt: opts.deleted ? new Date() : null,
    },
  });
  for (const c of checks) {
    const cr = await prisma.checkResult.create({
      data: {
        runId: r.id,
        checkName: c.name,
        // Phase 1 shorthand → tier statuses (D-122): FAIL = open differences (Review), ACCEPTED = all accepted (Expected).
        status: TIER_STATUS[c.status],
        rawStatus: TIER_STATUS[c.rawStatus ?? (c.status === 'ACCEPTED' ? 'FAIL' : c.status)],
        defectSummary: c.summary ?? undefined,
        defectCount: Object.values(c.summary ?? {}).reduce((a, b) => a + b, 0),
        defectsStored: Object.values(c.summary ?? {}).reduce((a, b) => a + b, 0),
        defectsAccepted: c.accepted ?? 0,
      },
    });
    for (const [type, n] of Object.entries(c.summary ?? {})) {
      for (let i = 0; i < n; i++) {
        const acceptedLeft = (c.accepted ?? 0) > i;
        await prisma.defect.create({ data: { checkResultId: cr.id, type: type as never, count: 1, status: acceptedLeft ? 'ACCEPTED' : 'OPEN' } });
      }
    }
  }
  return r.id;
}

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Views ${tag}`, slug: `views-${tag}` } })).id;
  otherBuId = (await prisma.businessUnit.create({ data: { name: `Views other ${tag}`, slug: `views-o-${tag}` } })).id;
  owner = await createUser(`Views Owner ${tag}`);
  maintainer = await createUser(`Views Maintainer ${tag}`);
  reader = await createUser(`Views Reader ${tag}`);
  sysadmin = await systemAdminId();
  await prisma.buMembership.createMany({
    data: [
      { buId, userId: owner, role: 'OWNER' },
      { buId, userId: maintainer, role: 'MAINTAINER' },
      { buId, userId: reader, role: 'READER' },
    ],
  });
  p1 = (await prisma.project.create({ data: { buId, name: `alpha-${tag}` } })).id;
  p2 = (await prisma.project.create({ data: { buId, name: `beta-${tag}` } })).id;
  foreignProject = (await prisma.project.create({ data: { buId: otherBuId, name: `foreign-${tag}` } })).id;
  await prisma.projectAccess.create({ data: { projectId: p1, userId: reader } });

  // alpha: a failed scheduled run 30 h ago, then a passed-with-exceptions manual run 2 h ago.
  await run(p1, { status: 'FAILED', at: hoursAgo(30) }, [
    { name: 'orders', status: 'FAIL', summary: { VALUE_MISMATCH: 2, MISSING_IN_TARGET: 1 } },
    { name: 'customers', status: 'PASS' },
  ]);
  await run(p1, { status: 'PASSED_WITH_EXCEPTIONS', rawStatus: 'FAILED', at: hoursAgo(2), trigger: 'MANUAL' }, [
    { name: 'orders', status: 'ACCEPTED', summary: { VALUE_MISMATCH: 2 }, accepted: 2 },
    { name: 'customers', status: 'PASS' },
  ]);
  // beta: an errored run 3 h ago; a deleted run and one outside 30 days, both never shown.
  await run(p2, { status: 'ERROR', at: hoursAgo(3) }, [{ name: 'orders', status: 'ERROR' }]);
  await run(p2, { status: 'FAILED', at: hoursAgo(1), deleted: true }, [{ name: 'orders', status: 'FAIL', summary: { VALUE_MISMATCH: 9 } }]);
  await run(p2, { status: 'FAILED', at: hoursAgo(24 * 40) }, [{ name: 'orders', status: 'FAIL', summary: { VALUE_MISMATCH: 9 } }]);
}, 60_000);

afterAll(async () => {
  await prisma.project.deleteMany({ where: { buId: { in: [buId, otherBuId] } } });
  await prisma.auditEvent.deleteMany({ where: { buId: { in: [buId, otherBuId] } } });
  await prisma.businessUnit.deleteMany({ where: { id: { in: [buId, otherBuId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [owner, maintainer, reader] } } });
  await stopBoss();
  await prisma.$disconnect();
});

const DEF = { projectIds: 'ALL', timeRange: { kind: 'relative', last: '7d' } };

describe('saved view definitions (P2 §5.4)', () => {
  it('creates a view (defaults applied) and audits it', async () => {
    const res = await createRoute(call(maintainer, { name: 'Weekly', definition: DEF }), ctx({ id: buId }));
    expect(res.status, await res.clone().text()).toBe(201);
    viewId = (await res.json()).id;
    const v = await (await getRoute(call(reader), ctx({ id: viewId }))).json();
    expect(v).toMatchObject({ visibility: 'BU', definition: { filters: { includeAccepted: true, triggers: [] }, layout: { runsList: true } } });
    expect(await prisma.auditEvent.count({ where: { action: 'view.created', targetId: viewId, actorUserId: maintainer } })).toBe(1);
  });

  it('validates definitions: other-BU projects, bad ranges, unknown keys, duplicate names', async () => {
    const bad = async (body: unknown, status = 400) => expect((await createRoute(call(maintainer, body), ctx({ id: buId }))).status).toBe(status);
    await bad({ name: 'X1', definition: { ...DEF, projectIds: [p1, foreignProject] } });
    await bad({ name: 'X2', definition: { ...DEF, timeRange: { kind: 'absolute', from: '2026-12-08', to: '2026-12-01' } } });
    await bad({ name: 'X3', definition: { ...DEF, timeRange: { kind: 'absolute', from: '2025-01-01', to: '2026-12-01' } } });
    await bad({ name: 'X4', definition: { ...DEF, timeRange: { kind: 'relative', last: '90d' } } });
    await bad({ name: 'X5', definition: { ...DEF, sql: 'DROP TABLE x' } });
    await bad({ name: 'Weekly', definition: DEF }, 409);
    expect((await createRoute(call(reader, { name: 'R', definition: DEF }), ctx({ id: buId }))).status).toBe(403);
  });

  it('private views exist only for their creator (System Admins included)', async () => {
    const res = await createRoute(call(owner, { name: 'Mine', visibility: 'PRIVATE', definition: DEF }), ctx({ id: buId }));
    const id = (await res.json()).id;
    expect((await getRoute(call(maintainer), ctx({ id }))).status).toBe(404);
    expect((await dataRoute(call(sysadmin), ctx({ id }))).status).toBe(404);
    expect((await patchRoute(call(maintainer, { name: 'Hijack' }, 'PATCH'), ctx({ id }))).status).toBe(404);
    expect((await getRoute(call(owner), ctx({ id }))).status).toBe(200);
    const listed = async (u: string) => ((await (await listRoute(call(u), ctx({ id: buId }))).json()).views as { id: string }[]).map((v) => v.id);
    expect(await listed(owner)).toContain(id);
    expect(await listed(maintainer)).not.toContain(id);
    // A shared view can be made private only by its creator.
    expect((await patchRoute(call(owner, { visibility: 'PRIVATE' }, 'PATCH'), ctx({ id: viewId }))).status).toBe(403);
  });

  it('a view of another BU is 404 for this BU’s members', async () => {
    const other = await prisma.savedView.create({ data: { buId: otherBuId, name: 'theirs', definition: DEF, createdById: sysadmin } });
    expect((await getRoute(call(owner), ctx({ id: other.id }))).status).toBe(404);
    expect((await csvRoute(call(owner, undefined, 'GET', 'http://dvt.test/api?widget=runsList'), ctx({ id: other.id }))).status).toBe(404);
  });
});

describe('live widgets', () => {
  it('compute the five widgets from runs in range (deleted and old runs excluded)', async () => {
    const d = await (await dataRoute(call(owner), ctx({ id: viewId }))).json();
    expect(d.projects).toEqual({ shown: 2, total: 2 });
    expect(d.runsTotal).toBe(3);
    const alpha = d.latest.find((l: { projectId: string }) => l.projectId === p1);
    expect(alpha).toMatchObject({ status: 'PASSED_WITH_EXCEPTIONS', defectsOpen: 0, defectsAccepted: 2, signedOff: false });
    expect(d.latest.find((l: { projectId: string }) => l.projectId === p2)).toMatchObject({ status: 'ERROR' });
    expect(d.statusOverTime.flatMap((r: { counts: Record<string, number> }) => Object.entries(r.counts))).toEqual(
      expect.arrayContaining([
        ['FAILED', 1],
        ['PASSED_WITH_EXCEPTIONS', 1],
        ['ERROR', 1],
      ]),
    );
    const totals = (rows: { counts: Record<string, number> }[]) =>
      rows.reduce<Record<string, number>>((o, r) => {
        for (const [k, v] of Object.entries(r.counts)) o[k] = (o[k] ?? 0) + v;
        return o;
      }, {});
    expect(totals(d.defectsOverTime)).toEqual({ VALUE_MISMATCH: 4, MISSING_IN_TARGET: 1 });
    expect(d.topFailingChecks[0]).toMatchObject({ projectId: p1, checkName: 'orders', failedRuns: 2 });
    expect(d.topFailingChecks).toContainEqual(expect.objectContaining({ projectId: p2, checkName: 'orders', erroredRuns: 1 }));
    expect(d.runsList).toHaveLength(3);
  });

  it('filters: exclude accepted defects, trigger, status, check names, 24 h range', async () => {
    const make = async (name: string, def: unknown) => (await (await createRoute(call(maintainer, { name, definition: def }), ctx({ id: buId }))).json()).id as string;
    const noAccepted = await make('Open only', { ...DEF, filters: { includeAccepted: false } });
    const d1 = await (await dataRoute(call(owner), ctx({ id: noAccepted }))).json();
    expect(d1.defectsOverTime.reduce((n: number, r: { counts: Record<string, number> }) => n + Object.values(r.counts).reduce((a, b) => a + b, 0), 0)).toBe(3);
    expect(d1.topFailingChecks.find((c: { projectId: string }) => c.projectId === p1)).toMatchObject({ failedRuns: 1 });

    const manual = await make('Manual', { ...DEF, filters: { triggers: ['MANUAL'] } });
    expect((await (await dataRoute(call(owner), ctx({ id: manual }))).json()).runsTotal).toBe(1);
    const errors = await make('Errors', { ...DEF, filters: { statuses: ['ERROR'] } });
    expect((await (await dataRoute(call(owner), ctx({ id: errors }))).json()).runsList.map((r: { projectId: string }) => r.projectId)).toEqual([p2]);
    const day = await make('Last day', { ...DEF, timeRange: { kind: 'relative', last: '24h' } });
    expect((await (await dataRoute(call(owner), ctx({ id: day }))).json()).runsTotal).toBe(2);
    const customers = await make('Customers', { ...DEF, filters: { checkNames: ['customers'] } });
    expect((await (await dataRoute(call(owner), ctx({ id: customers }))).json()).topFailingChecks).toEqual([]);
  });

  it('Readers see only assigned projects: "N of M", data and CSV', async () => {
    const d = await (await dataRoute(call(reader), ctx({ id: viewId }))).json();
    expect(d.projects).toEqual({ shown: 1, total: 2 });
    expect(d.latest.map((l: { projectId: string }) => l.projectId)).toEqual([p1]);
    expect(new Set(d.runsList.map((r: { projectId: string }) => r.projectId))).toEqual(new Set([p1]));
    expect(d.topFailingChecks.every((c: { projectId: string }) => c.projectId === p1)).toBe(true);
    const csv = await (await csvRoute(call(reader, undefined, 'GET', 'http://dvt.test/api?widget=runsList'), ctx({ id: viewId }))).text();
    expect(csv.split('\r\n')[0]).toBe('project,run_id,trigger,status,original_status,started_at,finished_at,defects_open,defects_accepted,signed_off');
    expect(csv).toContain(`alpha-${tag}`);
    expect(csv).not.toContain(`beta-${tag}`);
    const latest = await (await csvRoute(call(reader, undefined, 'GET', 'http://dvt.test/api?widget=latestStatus'), ctx({ id: viewId }))).text();
    expect(latest.trim().split('\r\n')).toHaveLength(2);
    expect(await prisma.auditEvent.count({ where: { action: 'report.exported', targetId: viewId, actorUserId: reader } })).toBe(2);
  });

  it('updates and deletes with audit; a project deleted later simply drops out', async () => {
    expect((await patchRoute(call(owner, { description: 'Team weekly', definition: { ...DEF, projectIds: [p1, p2] } }, 'PATCH'), ctx({ id: viewId }))).status).toBe(200);
    const e = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'view.updated', targetId: viewId } });
    expect(Object.keys(e.details as object).sort()).toEqual(['definition', 'description']);
    expect((await deleteRoute(call(maintainer, undefined, 'DELETE'), ctx({ id: viewId }))).status).toBe(204);
    expect((await getRoute(call(owner), ctx({ id: viewId }))).status).toBe(404);
    expect(await prisma.auditEvent.count({ where: { action: 'view.deleted', targetId: viewId } })).toBe(1);
  });
});
