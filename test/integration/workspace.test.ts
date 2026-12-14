import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { POST as createMonitorRoute } from '@/app/api/projects/[id]/monitors/route';
import { GET as listConnectionsRoute, POST as createConnectionRoute } from '@/app/api/projects/[id]/connections/route';
import { DELETE as deleteConnectionRoute, GET as getConnectionRoute, PUT as putConnectionRoute } from '@/app/api/connections/[id]/route';
import { GET as slotsRoute } from '@/app/api/connections/[id]/slots/route';
import { POST as testConnectionRoute } from '@/app/api/connections/test/route';
import { GET as listQuerySetsRoute, POST as createQuerySetRoute } from '@/app/api/projects/[id]/query-sets/route';
import { DELETE as deleteQuerySetRoute, GET as getQuerySetRoute, PUT as putQuerySetRoute } from '@/app/api/query-sets/[id]/route';
import { GET as querySetVersionsRoute } from '@/app/api/query-sets/[id]/versions/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { FIXTURES, readFixture } from './helpers';
import { as, createUser } from './personas';

/**
 * MR5 (SPEC_MONITORS_AND_RULES §1, §3, §4.1, §13): a project is a workspace — connections entered once
 * (no secrets back, delete blocked while used, live slots) and versioned query sets shared by monitors.
 */
const tag = randomUUID().slice(0, 8);
const SECRET = FIXTURES.targetPg.password;
const SOURCE_SQL = readFixture('fixtures/checks/source_checks.sql');
const TARGET_SQL = readFixture('fixtures/checks/target_checks.sql');

let buId = '';
let maintainer = '';
let reader = '';
let projectId = '';

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', url = 'http://dvt.test/api') =>
  new Request(url, { method, headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (res: Response, status: number) => {
  expect(res.status, await res.clone().text()).toBe(status);
  return res.status === 204 ? null : res.json();
};

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Workspace ${tag}`, slug: `workspace-${tag}` } })).id;
  maintainer = await createUser(`WS Maintainer ${tag}`);
  reader = await createUser(`WS Reader ${tag}`);
  await prisma.buMembership.create({ data: { buId, userId: maintainer, role: 'MAINTAINER' } });
  await prisma.buMembership.create({ data: { buId, userId: reader, role: 'READER' } });
  const p = await json(
    await createProjectRoute(
      call(maintainer, {
        buId,
        name: `workspace-${tag}`,
        timezone: 'UTC',
        schedule: { type: 'MANUAL' },
        source: { connection: { ...FIXTURES.sourcePg, label: 'Fixture source' }, sqlFile: { fileName: 'source.sql', content: SOURCE_SQL } },
        target: { connection: { ...FIXTURES.targetPg, label: 'Fixture target' }, sqlFile: { fileName: 'target.sql', content: TARGET_SQL } },
      }),
    ),
    201,
  );
  projectId = p.id;
  await prisma.projectAccess.create({ data: { projectId, userId: reader } });
}, 60_000);

afterAll(async () => {
  await prisma.project.deleteMany({ where: { id: projectId } });
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await stopBoss();
});

describe('workspace connections', () => {
  let connectionId = '';

  it('creates a connection once, never returns its secrets, and audits without them', async () => {
    const body = { name: 'Warehouse', maxConcurrentQueries: 2, connection: { ...FIXTURES.targetPg, label: 'Warehouse', password: SECRET } };
    const created = await json(await createConnectionRoute(call(maintainer, body), ctx({ id: projectId })), 201);
    connectionId = created.id;
    const one = await json(await getConnectionRoute(call(reader), ctx({ id: connectionId })), 200);
    expect(one).toMatchObject({ name: 'Warehouse', role: null, maxConcurrentQueries: 2, hasPassword: true, usedBy: [] });
    expect(JSON.stringify(one)).not.toContain(SECRET);
    expect(JSON.stringify(one)).not.toContain('passwordEnc');

    const list = await json(await listConnectionsRoute(call(reader), ctx({ id: projectId })), 200);
    expect(list.connections.map((c: { name: string }) => c.name)).toContain('Warehouse');
    expect(JSON.stringify(list)).not.toContain(SECRET);

    await json(await createConnectionRoute(call(maintainer, body), ctx({ id: projectId })), 409);
    expect((await createConnectionRoute(call(reader, body), ctx({ id: projectId }))).status).toBe(403);

    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'connection.created', targetId: connectionId } });
    expect(JSON.stringify(audit.details)).not.toContain(SECRET);
    expect(audit.details).toMatchObject({ name: 'Warehouse', maxConcurrentQueries: 2, secrets: ['passwordEnc'] });
  });

  it('updates with blank secrets kept, rejects a limit over the server cap, and tests by connectionId', async () => {
    const body = { name: 'Warehouse (renamed)', maxConcurrentQueries: 1, connection: { ...FIXTURES.targetPg, label: 'Warehouse', password: '' } };
    const updated = await json(await putConnectionRoute(call(maintainer, body, 'PUT'), ctx({ id: connectionId })), 200);
    expect(updated).toMatchObject({ name: 'Warehouse (renamed)', maxConcurrentQueries: 1, hasPassword: true });
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'connection.updated', targetId: connectionId } });
    expect(JSON.stringify(audit.details)).toContain('maxConcurrentQueries');
    expect(JSON.stringify(audit.details)).not.toContain('passwordEnc');

    await json(await putConnectionRoute(call(maintainer, { ...body, maxConcurrentQueries: 4 }, 'PUT'), ctx({ id: connectionId })), 400);

    // The stored (encrypted) password is used when the form sends it blank; the test holds one of its slots.
    const tested = await json(
      await testConnectionRoute(call(maintainer, { connectionId, connection: { ...FIXTURES.targetPg, password: '' } })),
      200,
    );
    expect(tested.ok).toBe(true);
    expect((await testConnectionRoute(call(reader, { connectionId, connection: FIXTURES.targetPg }))).status).toBe(403);

    const slots = await json(await slotsRoute(call(reader), ctx({ id: connectionId })), 200);
    expect(slots).toMatchObject({ limit: 1, inUse: [], waiting: 0 });
  });

  it('blocks deleting a connection a monitor uses, then deletes it once free', async () => {
    const qs = await prisma.querySet.findFirstOrThrow({ where: { projectId } });
    const form = await prisma.connection.findFirstOrThrow({ where: { projectId, role: 'SOURCE' } });
    const m = await json(
      await createMonitorRoute(
        call(maintainer, { name: `Uses warehouse ${tag}`, sourceConnectionId: form.id, targetConnectionId: connectionId, querySetId: qs.id, timezone: 'UTC' }),
        ctx({ id: projectId }),
      ),
      201,
    );
    const blocked = await json(await deleteConnectionRoute(call(maintainer, undefined, 'DELETE'), ctx({ id: connectionId })), 409);
    expect(blocked.error.code).toBe('CONNECTION_IN_USE');
    expect((await json(await getConnectionRoute(call(reader), ctx({ id: connectionId })), 200)).usedBy).toEqual([{ id: m.id, name: `Uses warehouse ${tag}` }]);

    await prisma.monitor.delete({ where: { id: m.id } });
    await json(await deleteConnectionRoute(call(maintainer, undefined, 'DELETE'), ctx({ id: connectionId })), 204);
    expect(await prisma.auditEvent.count({ where: { action: 'connection.deleted', targetId: connectionId } })).toBe(1);
  });
});

describe('query sets', () => {
  let querySetId = '';

  it('creates a query set from paired files, with checks named like another set’s', async () => {
    const created = await json(
      await createQuerySetRoute(call(maintainer, { name: 'Copy of the project checks', sourceFile: { fileName: 'source.sql', content: SOURCE_SQL }, targetFile: { fileName: 'target.sql', content: TARGET_SQL } }), ctx({ id: projectId })),
      201,
    );
    querySetId = created.id;
    const q = await json(await getQuerySetRoute(call(maintainer), ctx({ id: querySetId })), 200);
    expect(q.version).toBe(1);
    expect(q.checks.length).toBeGreaterThan(1);
    // Same check names as the Default set: names are unique per query set, not per project (MR §4.1).
    const defaultNames = (await prisma.check.findMany({ where: { projectId, querySetId: { not: querySetId } }, select: { name: true } })).map((c) => c.name);
    expect(q.checks.map((c: { name: string }) => c.name).some((n: string) => defaultNames.includes(n))).toBe(true);

    const list = await json(await listQuerySetsRoute(call(maintainer), ctx({ id: projectId })), 200);
    expect(list.querySets.find((x: { id: string }) => x.id === querySetId)).toMatchObject({ checkCount: q.checks.length, version: 1, usedBy: [] });
    expect((await listQuerySetsRoute(call(reader), ctx({ id: projectId }))).status).toBe(403);
  });

  it('rejects files that do not parse or pair, with line numbers, and saves nothing', async () => {
    const bad = await json(
      await createQuerySetRoute(call(maintainer, { name: 'Broken', sourceFile: { fileName: 'b.sql', content: '-- @check: a\nSELECT {{nope}} AS x;\n' } }), ctx({ id: projectId })),
      400,
    );
    expect(bad.error.code).toBe('SQL_PARSE_ERRORS');
    const unpaired = await json(
      await putQuerySetRoute(call(maintainer, { targetFile: { fileName: 't.sql', content: '-- @check: only_here\nSELECT 1 AS n;\n' } }, 'PUT'), ctx({ id: querySetId })),
      400,
    );
    expect(unpaired.error.code).toBe('PAIRING_ERRORS');
    expect((await prisma.querySet.findUniqueOrThrow({ where: { id: querySetId } })).version).toBe(1);
    expect(await prisma.querySet.count({ where: { projectId, name: 'Broken' } })).toBe(0);
  });

  it('versions every file change, keeps history, and detaches a project-synced monitor', async () => {
    const synced = await prisma.monitor.findFirstOrThrow({ where: { projectId, syncFromProject: true } });
    await prisma.monitor.update({ where: { id: synced.id }, data: { querySetId } });

    const r = await json(await putQuerySetRoute(call(maintainer, { targetFile: null }, 'PUT'), ctx({ id: querySetId })), 200);
    expect(r.version).toBe(2);
    // A rename alone is not a new version.
    expect((await json(await putQuerySetRoute(call(maintainer, { name: 'Same file both sides' }, 'PUT'), ctx({ id: querySetId })), 200)).version).toBe(2);

    const v = await json(await querySetVersionsRoute(call(maintainer, undefined, 'GET', 'http://dvt.test/api/x?files=1'), ctx({ id: querySetId })), 200);
    expect(v.versions.map((x: { version: number }) => x.version)).toEqual([2, 1]);
    expect(v.versions[0]).toMatchObject({ targetFile: null, author: `WS Maintainer ${tag}` });
    expect(v.versions[1].targetFile).toBe(TARGET_SQL);

    expect((await prisma.monitor.findUniqueOrThrow({ where: { id: synced.id } })).syncFromProject).toBe(false);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'querySet.updated', targetId: querySetId }, orderBy: { occurredAt: 'asc' } });
    expect(audit.details).toMatchObject({ changed: ['targetFile'], version: 2, monitorsDetachedFromProjectForm: [synced.name] });
    expect(JSON.stringify(audit.details)).not.toContain('SELECT');

    const blocked = await json(await deleteQuerySetRoute(call(maintainer, undefined, 'DELETE'), ctx({ id: querySetId })), 409);
    expect(blocked.error.code).toBe('QUERY_SET_IN_USE');
    const original = await prisma.querySet.findFirstOrThrow({ where: { projectId, id: { not: querySetId } } });
    await prisma.monitor.update({ where: { id: synced.id }, data: { querySetId: original.id } });
    await json(await deleteQuerySetRoute(call(maintainer, undefined, 'DELETE'), ctx({ id: querySetId })), 204);
    expect(await prisma.check.count({ where: { querySetId } })).toBe(0);
  });
});
