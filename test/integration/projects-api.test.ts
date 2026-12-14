import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_BU_ID } from '@/lib/bu';
import { as, systemAdminId } from './personas';
import { POST as createProjectRoute, GET as listProjectsRoute } from '@/app/api/projects/route';
import { DELETE as deleteProjectRoute, GET as getProjectRoute, PATCH as patchProjectRoute } from '@/app/api/projects/[id]/route';
import { PUT as putConnectionRoute } from '@/app/api/projects/[id]/connections/[role]/route';
import { POST as uploadSqlRoute } from '@/app/api/projects/[id]/connections/[role]/sql/route';
import { PATCH as patchCheckRoute } from '@/app/api/projects/[id]/checks/[checkId]/route';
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

function createBody(name: string, overrides: Record<string, unknown> = {}) {
  return {
    buId: DEFAULT_BU_ID,
    name: `${PREFIX}${name}-${Date.now()}`,
    description: 'created by projects-api.test.ts',
    timezone: 'America/Guatemala',
    schedule: { type: 'MANUAL' },
    source: { connection: sourceConnection, sqlFile: { fileName: 'source_checks.sql', content: SOURCE_SQL }, lastTest: { ok: true, message: 'Connected' } },
    target: { connection: targetConnection, sqlFile: { fileName: 'target_checks.sql', content: TARGET_SQL } },
    ...overrides,
  };
}

async function create(name: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const res = await createProjectRoute(json(createBody(name, overrides)));
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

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
  it('creates a project with both connections and paired checks, and never returns secrets', async () => {
    const id = await create('create');
    const res = await getProjectRoute(get(), ctx({ id }));
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const secret of [FIXTURES.sourcePg.password, FIXTURES.targetPg.password]) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/Enc"|v1:/);
    const detail = JSON.parse(text);
    expect(detail.connections.SOURCE).toMatchObject({ label: 'Fixture source', hasPassword: true, lastTestOk: true });
    expect(detail.connections.TARGET).toMatchObject({ hasPassword: true, lastTestOk: null, usesSourceFile: false });
    expect(detail.checks.length).toBeGreaterThan(3);
    expect(detail.parse.pairing.errors).toEqual([]);

    const stored = await prisma.connection.findFirstOrThrow({ where: { projectId: id, role: 'SOURCE' } });
    expect(stored.passwordEnc).not.toContain(FIXTURES.sourcePg.password);
    expect(decrypt(stored.passwordEnc!)).toBe(FIXTURES.sourcePg.password);

    const list = await (await listProjectsRoute(get('http://dvt.test/api/projects?bu=default'))).json();
    expect(list.projects.find((p: { id: string }) => p.id === id)).toMatchObject({ scheduleSummary: 'Manual only', lastRun: null });
  });

  it('rejects duplicates (409), invalid bodies (400 with paths) and unparseable files (400 with lines) without saving', async () => {
    const body = createBody('dup');
    expect((await createProjectRoute(json(body))).status).toBe(201);
    const dup = await createProjectRoute(json(body));
    expect(dup.status).toBe(409);
    expect((await dup.json()).error.code).toBe('NAME_TAKEN');

    const invalid = await createProjectRoute(json({ ...createBody('invalid'), timezone: 'Mars/Base' }));
    expect(invalid.status).toBe(400);
    const err = (await invalid.json()).error;
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.details[0].path).toBe('timezone');
    expect(JSON.stringify(err)).not.toContain(FIXTURES.sourcePg.password);

    const name = `${PREFIX}bad-sql-${Date.now()}`;
    const bad = await createProjectRoute(
      json({ ...createBody('x'), name, source: { connection: sourceConnection, sqlFile: { fileName: 'bad.sql', content: '-- @check: a\nDELETE FROM t;' } } }),
    );
    expect(bad.status).toBe(400);
    const badErr = (await bad.json()).error;
    expect(badErr.code).toBe('SQL_PARSE_ERRORS');
    expect(badErr.details[0]).toMatchObject({ side: 'SOURCE', line: expect.any(Number) });
    expect(await prisma.project.count({ where: { name } })).toBe(0);
  });

  it('PUT connection: blank secrets keep stored values; a new key never inherits the old passphrase', async () => {
    const sshConn = {
      ...sourceConnection,
      connectionType: 'SSH_TUNNEL',
      ssh: { host: 'localhost', port: 2222, username: 'dvt', authMethod: 'PRIVATE_KEY', privateKey: SSH_KEY, passphrase: 'old-pass' },
    };
    const id = await create('secrets', { source: { connection: sshConn, sqlFile: { fileName: 's.sql', content: SOURCE_SQL } } });
    const before = await prisma.connection.findFirstOrThrow({ where: { projectId: id, role: 'SOURCE' } });

    const keep = { ...sshConn, password: null, label: 'Renamed', ssh: { ...sshConn.ssh, privateKey: null, passphrase: null } };
    const r1 = await putConnectionRoute(json({ connection: keep }, 'PUT'), ctx({ id, role: 'source' }));
    expect(r1.status).toBe(200);
    const kept = await prisma.connection.findFirstOrThrow({ where: { projectId: id, role: 'SOURCE' } });
    expect(kept).toMatchObject({ label: 'Renamed', passwordEnc: before.passwordEnc, sshPrivateKeyEnc: before.sshPrivateKeyEnc, sshPassphraseEnc: before.sshPassphraseEnc });
    expect(kept.lastTestOk).toBeNull(); // saved without a fresh test → the old result no longer applies

    const newKey = { ...keep, ssh: { ...keep.ssh, privateKey: SSH_KEY } };
    await putConnectionRoute(json({ connection: newKey, lastTest: { ok: false, message: `boom ${FIXTURES.sourcePg.password}` } }, 'PUT'), ctx({ id, role: 'source' }));
    const rekeyed = await prisma.connection.findFirstOrThrow({ where: { projectId: id, role: 'SOURCE' } });
    expect(rekeyed.sshPassphraseEnc).toBeNull();
    expect(rekeyed.sshPrivateKeyEnc).not.toBe(before.sshPrivateKeyEnc);
    expect(rekeyed.lastTestOk).toBe(false);
    expect(rekeyed.lastTestMessage).not.toContain(FIXTURES.sourcePg.password);

    const direct = { ...keep, connectionType: 'DIRECT', ssh: null };
    await putConnectionRoute(json({ connection: direct }, 'PUT'), ctx({ id, role: 'source' }));
    const plain = await prisma.connection.findFirstOrThrow({ where: { projectId: id, role: 'SOURCE' } });
    expect(plain).toMatchObject({ connectionType: 'DIRECT', sshHost: null, sshPrivateKeyEnc: null, sshPassphraseEnc: null, passwordEnc: before.passwordEnc });

    expect((await putConnectionRoute(json({ connection: direct }, 'PUT'), ctx({ id, role: 'middle' }))).status).toBe(404);
  });

  it('re-uploading .sql re-pairs checks, keeps disabled toggles, and pairing errors block runs (422)', async () => {
    const id = await create('upload');
    const checks = await prisma.check.findMany({ where: { projectId: id }, orderBy: { sortOrder: 'asc' } });
    const toggled = checks[1];
    const r = await patchCheckRoute(json({ disabled: true }, 'PATCH'), ctx({ id, checkId: toggled.id }));
    expect(r.status).toBe(200);

    // Source re-upload: the toggled check stays disabled.
    const up = await uploadSqlRoute(json({ sqlFile: { fileName: 'source_v2.sql', content: SOURCE_SQL } }), ctx({ id, role: 'source' }));
    expect(up.status).toBe(200);
    const after = await prisma.check.findFirstOrThrow({ where: { projectId: id, name: toggled.name } });
    expect(after.disabled).toBe(true);

    // A file that does not parse is rejected and nothing changes.
    const bad = await uploadSqlRoute(json({ sqlFile: { fileName: 't.sql', content: '-- @check: x\nUPDATE t SET a = 1;' } }), ctx({ id, role: 'target' }));
    expect(bad.status).toBe(400);
    expect((await prisma.connection.findFirstOrThrow({ where: { projectId: id, role: 'TARGET' } })).sqlFileName).toBe('target_checks.sql');

    // A target file that parses but does not pair is saved, reported, and blocks runs.
    const unpaired = await uploadSqlRoute(json({ sqlFile: { fileName: 't.sql', content: '-- @check: only_here\nSELECT 1 AS x;' } }), ctx({ id, role: 'target' }));
    expect(unpaired.status).toBe(200);
    const summary = await unpaired.json();
    expect(summary.pairing.errors.length).toBeGreaterThan(0);
    const blocked = await runNowRoute(get(), ctx({ id }));
    expect(blocked.status).toBe(422);
    expect((await blocked.json()).error.code).toBe('CHECKS_INVALID');

    // Clearing the target file = reuse the source file → pairs again.
    const cleared = await uploadSqlRoute(json({ sqlFile: null }), ctx({ id, role: 'target' }));
    expect((await cleared.json()).pairing).toMatchObject({ errors: [], reusedSourceForTarget: true });
    const detail = await (await getProjectRoute(get(), ctx({ id }))).json();
    expect(detail.connections.TARGET.usesSourceFile).toBe(true);
    expect(detail.checks.find((c: { name: string }) => c.name === toggled.name).disabled).toBe(true);

    expect((await uploadSqlRoute(json({ sqlFile: null }), ctx({ id, role: 'source' }))).status).toBe(400);
  });

  it('PATCH schedule syncs pg-boss; DELETE removes the project and its schedules', async () => {
    const id = await create('schedule');
    const p = await patchProjectRoute(json({ schedule: { type: 'TWICE_DAILY', times: ['18:00', '06:30'] } }, 'PATCH'), ctx({ id }));
    expect(p.status).toBe(200);
    const boss = await getBoss();
    // The project form edits the schedule of its Default monitor (D-119).
    const monitor = await prisma.monitor.findFirstOrThrow({ where: { projectId: id }, select: { id: true } });
    const mine = (await boss.getSchedules(RUN_QUEUE)).filter((s) => s.key.startsWith(`monitor/${monitor.id}/`));
    expect(mine.map((s) => s.cron).sort()).toEqual(['0 18 * * *', '30 6 * * *']);
    expect(mine.every((s) => s.options?.tz === 'America/Guatemala')).toBe(true);
    expect(mine.map((s) => s.key)).toContain(monitorScheduleKey(monitor.id, 0));
    expect((await boss.getSchedules(RUN_QUEUE)).filter((s) => s.key.startsWith(`project/${id}/`))).toEqual([]);

    const detail = await (await getProjectRoute(get(), ctx({ id }))).json();
    expect(detail.scheduleSummary).toBe('Twice daily 06:30, 18:00 America/Guatemala');
    expect(detail.nextRuns).toHaveLength(5);

    expect((await patchProjectRoute(json({}, 'PATCH'), ctx({ id }))).status).toBe(400);

    expect((await deleteProjectRoute(get(), ctx({ id }))).status).toBe(204);
    expect((await boss.getSchedules(RUN_QUEUE)).filter((s) => s.key.startsWith(`monitor/${monitor.id}/`))).toEqual([]);
    expect((await getProjectRoute(get(), ctx({ id }))).status).toBe(404);
    expect((await deleteProjectRoute(get(), ctx({ id }))).status).toBe(404);
  });

  it('run now → 202, 409 while running; the report and paginated, filtered defects are served', async () => {
    const id = await create('run');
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
