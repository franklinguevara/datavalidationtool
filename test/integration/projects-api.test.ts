import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_BU_ID } from '@/lib/bu';
import { as, systemAdminId } from './personas';
import { POST as createProjectRoute, GET as listProjectsRoute } from '@/app/api/projects/route';
import { DELETE as deleteProjectRoute, GET as getProjectRoute, PATCH as patchProjectRoute } from '@/app/api/projects/[id]/route';
import { PUT as putConnectionRoute } from '@/app/api/connections/[id]/route';
import { GET as listRunsRoute, POST as runNowRoute } from '@/app/api/projects/[id]/runs/route';
import { GET as getRunRoute } from '@/app/api/runs/[runId]/route';
import { GET as defectsRoute } from '@/app/api/runs/[runId]/checks/[checkResultId]/defects/route';
import { GET as csvRoute } from '@/app/api/runs/[runId]/defects.csv/route';
import { GET as jsonRoute } from '@/app/api/runs/[runId]/report.json/route';
import { POST as parseRoute } from '@/app/api/sql/parse/route';
import { POST as previewRoute } from '@/app/api/schedule/preview/route';
import { decrypt } from '@/lib/crypto';
import { prisma } from '@/lib/db';
import { getBoss, RUN_QUEUE, stopBoss } from '@/lib/jobs/boss';
import { monitorScheduleKey, syncProjectSchedules } from '@/lib/jobs/schedules';
import { executeRun } from '@/lib/runs/execute-run';
import { FIXTURES, readFixture } from './helpers';
import { addConnection, buildWorkspace } from './workspace-builder';

/** Phase 4: the SPEC §12 API, called through the route handlers against the app DB and fixture databases. */
const PREFIX = 'itest-api-';
const SOURCE_SQL = readFixture('fixtures/checks/source_checks.sql');
const TARGET_SQL = readFixture('fixtures/checks/target_checks.sql');
const SSH_KEY = readFixture('fixtures/ssh/id_ed25519');

// Phase 1 API tests act as the Entra System Admin through the test bypass (P2 §10, gap analysis C-7).
let adminId = '';
const json = (body: unknown, method = 'POST') =>
  new Request('http://dvt.test/api', { method, headers: as(adminId, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
const get = (url = 'http://dvt.test/api') => new Request(url, { headers: as(adminId) });
const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });

const sourceConnection = { ...FIXTURES.sourcePg, label: 'Fixture source' };
const targetConnection = { ...FIXTURES.targetPg, label: 'Fixture target' };
const uniqueName = (name: string) => `${PREFIX}${name}-${Date.now()}`;

function createBody(name: string, overrides: Record<string, unknown> = {}) {
  return { buId: DEFAULT_BU_ID, name: uniqueName(name), description: 'created by projects-api.test.ts', timezone: 'America/Guatemala', ...overrides };
}

async function create(name: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const res = await createProjectRoute(json(createBody(name, overrides)));
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

/** A workspace with the fixture connections, both checks files and a Default monitor (MR §12.2). */
const workspace = (name: string, monitor: Record<string, unknown> = {}) =>
  buildWorkspace(adminId, {
    buId: DEFAULT_BU_ID,
    name: uniqueName(name),
    timezone: 'America/Guatemala',
    source: { connection: sourceConnection, label: 'Fixture source' },
    target: { connection: targetConnection, label: 'Fixture target' },
    sourceFile: { fileName: 'source_checks.sql', content: SOURCE_SQL },
    targetFile: { fileName: 'target_checks.sql', content: TARGET_SQL },
    monitor,
  });

beforeAll(async () => {
  adminId = await systemAdminId();
});

afterAll(async () => {
  const projects = await prisma.project.findMany({ where: { name: { startsWith: PREFIX } }, select: { id: true } });
  await prisma.project.deleteMany({ where: { name: { startsWith: PREFIX } } });
  for (const p of projects) await syncProjectSchedules(p.id).catch(() => undefined);
  await stopBoss();
  await prisma.$disconnect();
});

describe('projects API (SPEC §12)', () => {
  it('creates an empty workspace (name, description, time zone) and audits it', async () => {
    const id = await create('create');
    const detail = await (await getProjectRoute(get(), ctx({ id }))).json();
    expect(detail).toMatchObject({ id, description: 'created by projects-api.test.ts', timezone: 'America/Guatemala', monitors: 0, connections: 0, runningRunId: null });
    expect(await prisma.connection.count({ where: { projectId: id } })).toBe(0);
    expect(await prisma.monitor.count({ where: { projectId: id } })).toBe(0);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'project.created', targetId: id } });
    expect(audit.details).toEqual({ timezone: 'America/Guatemala', type: 'MIGRATION_VALIDATION' });

    const list = await (await listProjectsRoute(get('http://dvt.test/api/projects?bu=default'))).json();
    expect(list.projects.find((p: { id: string }) => p.id === id)).toMatchObject({ monitors: 0, monitorsEnabled: 0, engines: [], nextRun: null, lastRun: null });
  });

  it('rejects duplicates (409) and invalid or pre-monitor bodies (400 with paths) without saving', async () => {
    const body = createBody('dup');
    expect((await createProjectRoute(json(body))).status).toBe(201);
    const dup = await createProjectRoute(json(body));
    expect(dup.status).toBe(409);
    expect((await dup.json()).error.code).toBe('NAME_TAKEN');

    const invalid = await createProjectRoute(json(createBody('invalid', { timezone: 'Mars/Base' })));
    expect(invalid.status).toBe(400);
    const err = (await invalid.json()).error;
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.details[0].path).toBe('timezone');

    // Connections, files and schedules belong to the workspace and its monitors now (MR §1).
    const name = uniqueName('legacy');
    const legacy = await createProjectRoute(json({ ...createBody('x'), name, schedule: { type: 'MANUAL' }, source: { connection: sourceConnection } }));
    expect(legacy.status).toBe(400);
    expect(JSON.stringify(await legacy.json())).not.toContain(FIXTURES.sourcePg.password);
    expect(await prisma.project.count({ where: { name } })).toBe(0);
  });

  it('PUT connection: blank secrets keep stored values; a new key never inherits the old passphrase', async () => {
    const projectId = await create('secrets');
    const sshConn = {
      ...sourceConnection,
      connectionType: 'SSH_TUNNEL',
      ssh: { host: 'localhost', port: 2222, username: 'dvt', authMethod: 'PRIVATE_KEY', privateKey: SSH_KEY, passphrase: 'old-pass' },
    };
    const id = await addConnection(adminId, projectId, 'Through the bastion', sshConn);
    const before = await prisma.connection.findUniqueOrThrow({ where: { id } });
    const put = (connection: unknown, lastTest: unknown = null) => putConnectionRoute(json({ name: 'Through the bastion', maxConcurrentQueries: 3, connection, lastTest }, 'PUT'), ctx({ id }));

    const keep = { ...sshConn, password: null, label: 'Renamed', ssh: { ...sshConn.ssh, privateKey: null, passphrase: null } };
    const r1 = await put(keep);
    expect(r1.status, await r1.clone().text()).toBe(200);
    const kept = await prisma.connection.findUniqueOrThrow({ where: { id } });
    expect(kept).toMatchObject({ label: 'Renamed', passwordEnc: before.passwordEnc, sshPrivateKeyEnc: before.sshPrivateKeyEnc, sshPassphraseEnc: before.sshPassphraseEnc });
    expect(kept.lastTestOk).toBeNull(); // saved without a fresh test → the old result no longer applies

    const newKey = { ...keep, ssh: { ...keep.ssh, privateKey: SSH_KEY } };
    await put(newKey, { ok: false, message: `boom ${FIXTURES.sourcePg.password}` });
    const rekeyed = await prisma.connection.findUniqueOrThrow({ where: { id } });
    expect(rekeyed.sshPassphraseEnc).toBeNull();
    expect(rekeyed.sshPrivateKeyEnc).not.toBe(before.sshPrivateKeyEnc);
    expect(rekeyed.lastTestOk).toBe(false);
    expect(rekeyed.lastTestMessage).not.toContain(FIXTURES.sourcePg.password);

    const direct = { ...keep, connectionType: 'DIRECT', ssh: null };
    await put(direct);
    const plain = await prisma.connection.findUniqueOrThrow({ where: { id } });
    expect(plain).toMatchObject({ connectionType: 'DIRECT', sshHost: null, sshPrivateKeyEnc: null, sshPassphraseEnc: null, passwordEnc: before.passwordEnc });
    expect(decrypt(plain.passwordEnc!)).toBe(FIXTURES.sourcePg.password);

    expect((await putConnectionRoute(json({ name: 'x', connection: direct }, 'PUT'), ctx({ id: 'missing' }))).status).toBe(404);
  });

  it('PATCH edits name, description and time zone only; DELETE removes the project and its monitors’ schedules', async () => {
    const ws = await workspace('schedule', { schedule: { type: 'TWICE_DAILY', times: ['18:00', '06:30'] }, timezone: 'America/Guatemala' });
    const id = ws.projectId;
    const boss = await getBoss();
    const mine = (await boss.getSchedules(RUN_QUEUE)).filter((s) => s.key.startsWith(`monitor/${ws.monitorId}/`));
    expect(mine.map((s) => s.cron).sort()).toEqual(['0 18 * * *', '30 6 * * *']);
    expect(mine.every((s) => s.options?.tz === 'America/Guatemala')).toBe(true);
    expect(mine.map((s) => s.key)).toContain(monitorScheduleKey(ws.monitorId!, 0));

    const list = await (await listProjectsRoute(get('http://dvt.test/api/projects?bu=default'))).json();
    expect(list.projects.find((p: { id: string }) => p.id === id)).toMatchObject({ monitors: 1, monitorsEnabled: 1, engines: ['POSTGRES'], nextRun: expect.any(String) });

    const p = await patchProjectRoute(json({ name: uniqueName('renamed'), timezone: 'UTC' }, 'PATCH'), ctx({ id }));
    expect(p.status).toBe(200);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'project.updated', targetId: id } });
    expect(Object.keys(audit.details as object).sort()).toEqual(['name', 'timezone']);
    // The project's time zone is a display default: the monitor keeps its own schedule and zone.
    expect((await boss.getSchedules(RUN_QUEUE)).filter((s) => s.key.startsWith(`monitor/${ws.monitorId}/`)).every((s) => s.options?.tz === 'America/Guatemala')).toBe(true);

    expect((await patchProjectRoute(json({}, 'PATCH'), ctx({ id }))).status).toBe(400);
    expect((await patchProjectRoute(json({ schedule: { type: 'MANUAL' } }, 'PATCH'), ctx({ id }))).status).toBe(400);
    expect((await patchProjectRoute(json({ enabled: false }, 'PATCH'), ctx({ id }))).status).toBe(400);

    expect((await deleteProjectRoute(get(), ctx({ id }))).status).toBe(204);
    expect((await boss.getSchedules(RUN_QUEUE)).filter((s) => s.key.startsWith(`monitor/${ws.monitorId}/`))).toEqual([]);
    expect((await getProjectRoute(get(), ctx({ id }))).status).toBe(404);
    expect((await deleteProjectRoute(get(), ctx({ id }))).status).toBe(404);
  });

  it('run now → 202, 409 while running; the report and paginated, filtered defects are served', async () => {
    const { projectId: id } = await workspace('run');
    const started = await runNowRoute(get(), ctx({ id }));
    expect(started.status).toBe(202);
    const { runId } = await started.json();
    const busy = await runNowRoute(get(), ctx({ id }));
    expect(busy.status).toBe(409);
    expect((await busy.json()).error).toMatchObject({ code: 'RUN_IN_PROGRESS', details: { runningRunId: runId } });

    await executeRun(runId); // what the worker would do with the queued job

    const runs = await (await listRunsRoute(get('http://dvt.test/api?page=1'), ctx({ id }))).json();
    expect(runs).toMatchObject({ page: 1, pageSize: 20, total: 1 });
    expect(runs.runs[0]).toMatchObject({ id: runId, trigger: 'MANUAL', status: 'NEEDS_REVIEW' });

    const report = await (await getRunRoute(get(), ctx({ runId }))).json();
    expect(report.status).toBe('NEEDS_REVIEW');
    expect(JSON.stringify(report)).not.toContain(FIXTURES.sourcePg.password);
    const order = report.results.map((r: { status: string }) => r.status);
    expect(order).toEqual([...order].sort((a: string, b: string) => ['ERROR', 'EXTREME', 'REVIEW', 'EXPECTED', 'PASS'].indexOf(a) - ['ERROR', 'EXTREME', 'REVIEW', 'EXPECTED', 'PASS'].indexOf(b)));

    const failing = report.results.find((r: { status: string; defectCount: number }) => r.status === 'REVIEW' && r.defectCount > 1);
    const url = (q: string) => `http://dvt.test/api?${q}`;
    const all = await (await defectsRoute(get(url('page=1')), ctx({ runId, checkResultId: failing.id }))).json();
    expect(all).toMatchObject({ page: 1, pageSize: 50, total: failing.defectsStored });
    const type = all.defects[0].type;
    const byType = await (await defectsRoute(get(url(`type=${type}`)), ctx({ runId, checkResultId: failing.id }))).json();
    expect(byType.total).toBe(failing.defectSummary[type]);
    expect(byType.defects.every((d: { type: string }) => d.type === type)).toBe(true);

    expect((await defectsRoute(get(url('type=NOPE')), ctx({ runId, checkResultId: failing.id }))).status).toBe(400);
    expect((await defectsRoute(get(), ctx({ runId, checkResultId: 'missing' }))).status).toBe(404);
    expect((await getRunRoute(get(), ctx({ runId: 'missing' }))).status).toBe(404);

    // NULL vs empty string stays a visible defect in both exports (D-035): empty cell vs "" in CSV, null vs "" in JSON.
    const csv = await (await csvRoute(get(), ctx({ runId }))).text();
    expect(csv).toContain('products_by_sku,VALUE_MISMATCH,"{""sku"":""P-005""}",description,,"",1,,OPEN,,,,value,value,NULL vs value,REVIEW,\r\n');
    // Numeric differences export as plain signed numbers, which the formula guard leaves alone.
    expect(csv).toContain(',balance,250,255,1,,OPEN,,,,value,value,+5,REVIEW,\r\n');
    expect(csv.trim().split('\r\n')).toHaveLength(1 + report.defectsTotal);
    const exported = await (await jsonRoute(get(), ctx({ runId }))).json();
    const p005 = exported.checks
      .find((c: { checkName: string }) => c.checkName === 'products_by_sku')
      .defects.find((d: { type: string }) => d.type === 'VALUE_MISMATCH');
    expect(p005).toMatchObject({ key: { sku: 'P-005' }, column: 'description', sourceValue: null, targetValue: '' });
  });

  it('parse and schedule preview endpoints work without saving anything', async () => {
    const one = await (await parseRoute(json({ content: SOURCE_SQL }))).json();
    expect(one.checks.length).toBeGreaterThan(3);
    expect(one.checks[0]).toMatchObject({ name: 'customers_row_count', line: 3 });
    const paired = await (await parseRoute(json({ source: SOURCE_SQL, target: '-- @check: zzz\nSELECT 1 AS a;' }))).json();
    expect(paired.pairing.errors.length).toBeGreaterThan(0);

    const prev = await (await previewRoute(json({ schedule: { type: 'EVERY_N_HOURS', everyHours: 2, minute: 15 }, timezone: 'UTC' }))).json();
    expect(prev).toMatchObject({ cronExpressions: ['15 */2 * * *'], highFrequency: true });
    expect(prev.nextRuns).toHaveLength(5);
    expect((await previewRoute(json({ schedule: { type: 'CUSTOM', cron: '* *' }, timezone: 'UTC' }))).status).toBe(400);
  });
});
