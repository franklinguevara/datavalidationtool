import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { POST as projectRunNowRoute } from '@/app/api/projects/[id]/runs/route';
import { GET as listMonitorsRoute, POST as createMonitorRoute } from '@/app/api/projects/[id]/monitors/route';
import { DELETE as deleteMonitorRoute, GET as getMonitorRoute, PUT as putMonitorRoute } from '@/app/api/monitors/[id]/route';
import { GET as monitorRunsRoute, POST as monitorRunNowRoute } from '@/app/api/monitors/[id]/runs/route';
import { GET as nextRunsRoute } from '@/app/api/monitors/[id]/next-runs/route';
import { encrypt } from '@/lib/crypto';
import { prisma } from '@/lib/db';
import { PGBOSS_SCHEMA, RUN_QUEUE, stopBoss } from '@/lib/jobs/boss';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { handleRunJob } from '@/lib/jobs/worker';
import { recoverStaleRuns } from '@/lib/jobs/maintenance';
import { pairStoredFiles } from '@/lib/projects/pairing';
import { createMonitorRun } from '@/lib/runs/create-monitor-run';
import { seedMonitorsDemo } from '@/lib/demo/seed';
import { executeRun } from '@/lib/runs/execute-run';
import { FIXTURES, readFixture, reachable } from './helpers';
import { as, createUser } from './personas';

/** MR3 checkpoint (SPEC_MONITORS_AND_RULES §2): monitors run on their own, with windows, chaining and freshness. */
const tag = randomUUID().slice(0, 8);
const oracleUp = await reachable(15210);

let buId = '';
let maintainer = '';
let reader = '';
let projectId = '';
let defaultMonitorId = '';
let sourceConnId = '';
let targetConnId = '';
const qs: Record<string, string> = {};

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new Request('http://dvt.test/api', { method, headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });

/** A query set whose checks are written for both sides (same file), stored like the migration stores them. */
async function addQuerySet(name: string, sourceFile: string, targetFile: string | null = null): Promise<string> {
  const pairing = pairStoredFiles(sourceFile, targetFile).pairing;
  expect(pairing.errors, JSON.stringify(pairing.errors)).toEqual([]);
  const q = await prisma.querySet.create({ data: { projectId, name, sourceFileName: `${name}.sql`, sourceFile, targetFileName: targetFile ? `${name}-target.sql` : null, targetFile } });
  await prisma.check.createMany({
    data: pairing.checks.map((c) => ({
      projectId,
      querySetId: q.id,
      name: c.name,
      description: c.description,
      sourceSql: c.sourceSql,
      targetSql: c.targetSql,
      keyColumns: c.keyColumns,
      ignoreColumns: c.ignoreColumns,
      tolerance: c.tolerance,
      caseInsensitive: c.caseInsensitive,
      trim: c.trim,
      sortOrder: c.sortOrder,
    })),
  });
  return q.id;
}

const body = (over: Record<string, unknown>) => ({
  sourceConnectionId: sourceConnId,
  targetConnectionId: targetConnId,
  querySetId: qs.ping,
  timezone: 'America/Chicago',
  ...over,
});

async function createMonitor(over: Record<string, unknown>): Promise<string> {
  const res = await createMonitorRoute(call(maintainer, body(over)), ctx({ id: projectId }));
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()).id;
}

async function runNow(monitorId: string, payload?: unknown): Promise<Response> {
  return monitorRunNowRoute(call(maintainer, payload), ctx({ id: monitorId }));
}

async function runAndExecute(monitorId: string, payload?: unknown): Promise<string> {
  const res = await runNow(monitorId, payload);
  expect(res.status, await res.clone().text()).toBe(202);
  const { runId } = await res.json();
  await executeRun(runId);
  return runId;
}

const getRun = (id: string) => prisma.run.findUniqueOrThrow({ where: { id } });
const pastHour = () => {
  const end = new Date(Math.floor(Date.now() / 3600_000) * 3600_000);
  return { start: new Date(end.getTime() - 3600_000).toISOString(), end: end.toISOString() };
};

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Monitors ${tag}`, slug: `monitors-${tag}` } })).id;
  maintainer = await createUser(`Monitors Maintainer ${tag}`);
  reader = await createUser(`Monitors Reader ${tag}`);
  await prisma.buMembership.create({ data: { buId, userId: maintainer, role: 'MAINTAINER' } });
  const res = await createProjectRoute(
    call(maintainer, {
      buId,
      name: `monitors-${tag}`,
      timezone: 'America/Chicago',
      schedule: { type: 'MANUAL' },
      source: { connection: { ...FIXTURES.sourcePg, label: 'Fixture source' }, sqlFile: { fileName: 'source.sql', content: readFixture('fixtures/checks/source_checks.sql') } },
      target: { connection: { ...FIXTURES.targetPg, label: 'Fixture target' }, sqlFile: { fileName: 'target.sql', content: readFixture('fixtures/checks/target_checks.sql') } },
    }),
  );
  expect(res.status, await res.clone().text()).toBe(201);
  projectId = (await res.json()).id;
  await prisma.buMembership.create({ data: { buId, userId: reader, role: 'READER' } });
  await prisma.projectAccess.create({ data: { projectId, userId: reader } });

  // Saving the project migrated it (D-119): the Default monitor follows the project form.
  const m = await prisma.monitor.findFirstOrThrow({ where: { projectId }, include: { sourceConnection: true, targetConnection: true } });
  expect(m).toMatchObject({ name: 'Default', syncFromProject: true });
  defaultMonitorId = m.id;
  sourceConnId = m.sourceConnectionId;
  targetConnId = m.targetConnectionId;

  qs.ping = await addQuerySet('ping', '-- @check: ping\n-- @key: id\nSELECT 1 AS id, \'a\' AS v;\n');
  qs.windowed = await addQuerySet(
    'windowed',
    [
      '-- @check: w_one',
      '-- @key: id',
      "SELECT 1 AS id, 'a' AS v WHERE {{window_start}} < {{window_end}};",
      '',
      '-- @check: w_two',
      '-- @key: id',
      "SELECT 2 AS id, 'b' AS v WHERE {{window_start}} < {{window_end}};",
      '',
    ].join('\n'),
  );
}, 180_000);

afterAll(async () => {
  await prisma.run.updateMany({ where: { projectId }, data: { monitorId: null } });
  await prisma.project.deleteMany({ where: { buId } });
  await syncProjectSchedules(projectId).catch(() => undefined);
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await prisma.user.deleteMany({ where: { id: { in: [maintainer, reader] } } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('monitor API and validation (MR §2.6, §13)', () => {
  it('creates a monitor; every §2.6 error comes back as 400; names are unique per project', async () => {
    const bad = await createMonitorRoute(call(maintainer, body({ name: 'Bad', targetConnectionId: sourceConnId, checkSelection: ['nope'] })), ctx({ id: projectId }));
    expect(bad.status).toBe(400);
    const err = (await bad.json()).error;
    expect(err.code).toBe('MONITOR_INVALID');
    expect(err.details.map((d: { message: string }) => d.message).join(' | ')).toMatch(/different connections.*Not in the query set: nope/);

    const id = await createMonitor({ name: 'Ping' });
    const again = await createMonitorRoute(call(maintainer, body({ name: 'Ping' })), ctx({ id: projectId }));
    expect(again.status).toBe(409);

    const list = await (await listMonitorsRoute(call(reader), ctx({ id: projectId }))).json();
    expect(list.monitors.map((m: { name: string }) => m.name)).toEqual(expect.arrayContaining(['Default', 'Ping']));
    const qsRow = await prisma.querySet.findUniqueOrThrow({ where: { id: qs.ping } });
    expect(qsRow.firstUsedEngines).toEqual({ source: 'POSTGRES', target: 'POSTGRES' });
    const audit = await prisma.auditEvent.findFirst({ where: { action: 'monitor.created', targetId: id } });
    expect(audit?.actorUserId).toBe(maintainer);
  });

  it('warns when checks use window placeholders but the monitor has no window', async () => {
    const res = await createMonitorRoute(call(maintainer, body({ name: 'No window', querySetId: qs.windowed })), ctx({ id: projectId }));
    expect(res.status).toBe(201);
    expect((await res.json()).warnings[0].message).toMatch(/no window/);
  });

  it('Report Readers see monitors without SQL and cannot run them', async () => {
    const id = await createMonitor({ name: 'Reader view', freshness: { targetSql: 'SELECT true AS ready' } });
    const seen = await (await getMonitorRoute(call(reader), ctx({ id }))).json();
    expect(seen.freshnessConfig.targetSql).toBe('(hidden)');
    const mine = await (await getMonitorRoute(call(maintainer), ctx({ id }))).json();
    expect(mine.freshnessConfig.targetSql).toBe('SELECT true AS ready');
    expect((await monitorRunNowRoute(call(reader, {}), ctx({ id }))).status).toBe(403);
  });

  it('next runs list five times with the window each would bind', async () => {
    const id = await createMonitor({
      name: 'Hourly windowed',
      querySetId: qs.windowed,
      schedule: { type: 'EVERY_N_HOURS', everyHours: 1, minute: 0 },
      window: { mode: 'PREVIOUS_INTERVAL', lagMinutes: 30 },
    });
    const r = await (await nextRunsRoute(call(reader), ctx({ id }))).json();
    expect(r.runs).toHaveLength(5);
    const first = r.runs[0];
    expect(new Date(first.window.end).getTime()).toBe(new Date(first.at).getTime() - 30 * 60_000);
    expect(new Date(first.window.end).getTime() - new Date(first.window.start).getTime()).toBe(3600_000);
  });
});

describe('running a monitor (MR §2.2, §2.4)', () => {
  it('Run now with a check subset and a custom window; 409 while running; bad windows and checks are 422', async () => {
    const id = await createMonitor({ name: 'Windowed', querySetId: qs.windowed, window: { mode: 'ROLLING', rollingMinutes: 60 } });
    const w = pastHour();
    const res = await runNow(id, { checks: ['w_one'], window: w });
    expect(res.status).toBe(202);
    const { runId } = await res.json();
    expect((await runNow(id, {})).status).toBe(409);
    await executeRun(runId);
    const run = await getRun(runId);
    expect(run).toMatchObject({ status: 'PASSED', trigger: 'MANUAL', monitorId: id, checksTotal: 1, querySetVersion: 1 });
    expect(run.windowStart?.toISOString()).toBe(w.start);
    expect(run.windowEnd?.toISOString()).toBe(w.end);
    expect((run.snapshot as { monitor: { windowSource: string; checksSubset: string[] } }).monitor).toMatchObject({ windowSource: 'custom', checksSubset: ['w_one'] });
    expect(await prisma.checkResult.findMany({ where: { runId }, select: { checkName: true } })).toEqual([{ checkName: 'w_one' }]);

    const future = { start: new Date(Date.now() + 3600_000).toISOString(), end: new Date(Date.now() + 7200_000).toISOString() };
    const bad = await runNow(id, { window: future });
    expect(bad.status).toBe(422);
    expect((await bad.json()).error.message).toMatch(/future/);
    expect((await runNow(id, { checks: ['ping'] })).status).toBe(422);

    // ROLLING without a custom window: the last 60 minutes ending at run start.
    const rolling = await getRun(await runAndExecute(id));
    expect(rolling.windowEnd!.getTime() - rolling.windowStart!.getTime()).toBe(3600_000);
    expect(rolling.status).toBe('PASSED');

    const history = await (await monitorRunsRoute(call(reader), ctx({ id }))).json();
    expect(history.runs.map((r: { id: string }) => r.id)).toEqual([rolling.id, runId]);
  });

  it('overlap protection is per monitor: a tick while it runs is SKIPPED; another monitor is not blocked', async () => {
    const a = await createMonitor({ name: 'Overlap A' });
    const b = await createMonitor({ name: 'Overlap B' });
    const first = await createMonitorRun(a, { trigger: 'SCHEDULED', onBusy: 'skip' });
    expect(first.status).toBe('RUNNING');
    const second = await createMonitorRun(a, { trigger: 'SCHEDULED', onBusy: 'skip' });
    expect(second.status).toBe('SKIPPED');
    if (second.status === 'SKIPPED') expect(await getRun(second.runId)).toMatchObject({ status: 'SKIPPED', statusReason: 'previous run still in progress', monitorId: a });
    const other = await createMonitorRun(b, { trigger: 'SCHEDULED', onBusy: 'skip' });
    expect(other.status).toBe('RUNNING');
    if (first.status === 'RUNNING') await executeRun(first.runId);
    if (other.status === 'RUNNING') await executeRun(other.runId);
  });

  it('a schedule tick runs the monitor; disabled monitors are ignored; a pre-monitor project tick runs the Default monitor', async () => {
    const id = await createMonitor({ name: 'Ticked' });
    await handleRunJob({ monitorId: id, trigger: 'SCHEDULED' });
    const queued = await prisma.run.findFirstOrThrow({ where: { monitorId: id } });
    expect(queued).toMatchObject({ trigger: 'SCHEDULED', status: 'RUNNING' });
    await handleRunJob({ runId: queued.id });
    expect((await getRun(queued.id)).status).toBe('PASSED');

    const off = await createMonitor({ name: 'Disabled', enabled: false });
    await handleRunJob({ monitorId: off, trigger: 'SCHEDULED' });
    expect(await prisma.run.count({ where: { monitorId: off } })).toBe(0);

    const before = await prisma.run.count({ where: { monitorId: defaultMonitorId } });
    await handleRunJob({ projectId, trigger: 'SCHEDULED' });
    expect(await prisma.run.count({ where: { monitorId: defaultMonitorId } })).toBe(before + 1);
    const tick = await prisma.run.findFirstOrThrow({ where: { monitorId: defaultMonitorId }, orderBy: { startedAt: 'desc' } });
    await executeRun(tick.id);
  });

  it('Run now on the project starts every enabled monitor', async () => {
    const res = await projectRunNowRoute(call(maintainer, {}), ctx({ id: projectId }));
    expect(res.status).toBe(202);
    const r = await res.json();
    const enabled = await prisma.monitor.count({ where: { projectId, enabled: true } });
    expect(r.runIds).toHaveLength(enabled);
    expect(r.runId).toBe(r.runIds[0]);
    for (const id of r.runIds) await executeRun(id);
  });
});

describe('chaining (MR §2.3)', () => {
  it('a passing upstream starts its downstream monitor with the upstream window; ON_SUCCESS waits for success', async () => {
    const up = await createMonitor({ name: 'Upstream' });
    const down = await createMonitor({ name: 'Downstream', upstream: [{ monitorId: up }] });
    const onFailure = await createMonitor({ name: 'After Default (success)', upstream: [{ monitorId: defaultMonitorId }] });
    const always = await createMonitor({ name: 'After Default (any)', upstream: [{ monitorId: defaultMonitorId, condition: 'ON_COMPLETION' }] });

    const w = pastHour();
    const upRun = await runAndExecute(up, { window: w });
    expect((await getRun(upRun)).status).toBe('PASSED');
    const chained = await prisma.run.findFirstOrThrow({ where: { monitorId: down, upstreamRunId: upRun } });
    expect(chained).toMatchObject({ trigger: 'CHAINED', status: 'RUNNING' });
    expect(chained.windowStart?.toISOString()).toBe(w.start);
    expect((chained.snapshot as { monitor: { windowSource: string } }).monitor.windowSource).toBe('upstream');
    await executeRun(chained.id);
    expect((await getRun(chained.id)).status).toBe('PASSED');

    // Default compares the fixture tables: FAILED (19 differences).
    const defRun = await runAndExecute(defaultMonitorId);
    expect((await getRun(defRun)).status).toBe('NEEDS_REVIEW');
    expect(await prisma.run.count({ where: { monitorId: onFailure } })).toBe(0);
    const any = await prisma.run.findFirstOrThrow({ where: { monitorId: always, upstreamRunId: defRun } });
    expect(any.trigger).toBe('CHAINED');
    await executeRun(any.id);
  });

  it('rejects a loop on save', async () => {
    const a = await createMonitor({ name: 'Loop A' });
    const b = await createMonitor({ name: 'Loop B', upstream: [{ monitorId: a }] });
    const res = await putMonitorRoute(call(maintainer, body({ name: 'Loop A', upstream: [{ monitorId: b }] }), 'PUT'), ctx({ id: a }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/loop/);
  });
});

describe('freshness (MR §2.5)', () => {
  it('not ready → waits (RUNNING, retry queued) → ready → the checks run', async () => {
    const id = await createMonitor({ name: 'Fresh', freshness: { targetSql: 'SELECT now() AS last_loaded_at', retryEveryMinutes: 1, maxWaitMinutes: 60 } });
    // A window ending 2 s from now: the first attempt sees last_loaded_at < window end.
    const end = new Date(Date.now() + 2000);
    const runId = await runAndExecute(id, { window: { start: new Date(end.getTime() - 3600_000).toISOString(), end: end.toISOString() } });
    const waiting = await getRun(runId);
    expect(waiting).toMatchObject({ status: 'RUNNING', freshnessAttempts: 1 });
    expect(waiting.statusReason).toMatch(/^Waiting for data \(attempt 1\): target: last_loaded_at .* < /);
    const jobs = await prisma.$queryRawUnsafe<{ start_after: Date }[]>(`SELECT start_after FROM ${PGBOSS_SCHEMA}.job WHERE name = $1 AND data->>'runId' = $2`, RUN_QUEUE, runId);
    // Run now queued one job at once (not consumed: no worker in tests); the retry is queued about a minute later.
    const retries = jobs.filter((j) => j.start_after.getTime() > Date.now() + 50_000);
    expect(retries).toHaveLength(1);

    await new Promise((r) => setTimeout(r, 2200));
    await handleRunJob({ runId }); // the retry job
    expect(await getRun(runId)).toMatchObject({ status: 'PASSED', freshnessAttempts: 2, statusReason: null });
  });

  it('never ready within the max wait → NOT_READY, audited, no chain', async () => {
    const id = await createMonitor({ name: 'Stale', freshness: { targetSql: 'SELECT false AS ready', retryEveryMinutes: 1, maxWaitMinutes: 2 } });
    const after = await createMonitor({ name: 'After stale', upstream: [{ monitorId: id, condition: 'ON_COMPLETION' }] });
    const runId = await runAndExecute(id);
    expect(await getRun(runId)).toMatchObject({ status: 'RUNNING', freshnessAttempts: 1 });
    // The max wait has passed when the retry comes.
    await prisma.run.update({ where: { id: runId }, data: { startedAt: new Date(Date.now() - 3 * 60_000) } });
    await executeRun(runId);
    const run = await getRun(runId);
    expect(run).toMatchObject({ status: 'NOT_READY', rawStatus: 'NOT_READY', freshnessAttempts: 2 });
    expect(run.statusReason).toBe('Data not ready after 2 attempts: target: ready = false');
    expect(await prisma.checkResult.count({ where: { runId } })).toBe(0);
    expect(await prisma.auditEvent.count({ where: { action: 'run.notReady', targetId: runId } })).toBe(1);
    expect(await prisma.run.count({ where: { monitorId: after } })).toBe(0);
  });

  it('stale-run recovery leaves a run waiting for its data alone until its max wait has passed', async () => {
    const id = await createMonitor({ name: 'Long wait', freshness: { targetSql: 'SELECT false AS ready', retryEveryMinutes: 15, maxWaitMinutes: 600 } });
    const r = await createMonitorRun(id, { trigger: 'SCHEDULED', onBusy: 'skip' });
    if (r.status !== 'RUNNING') throw new Error(r.status);
    // Older than DVT_RUN_STALE_MINUTES (120) but inside max wait (600) + 120.
    await prisma.run.update({ where: { id: r.runId }, data: { startedAt: new Date(Date.now() - 300 * 60_000), freshnessAttempts: 3 } });
    await recoverStaleRuns();
    expect((await getRun(r.runId)).status).toBe('RUNNING');
    await prisma.run.update({ where: { id: r.runId }, data: { startedAt: new Date(Date.now() - 800 * 60_000) } });
    await recoverStaleRuns();
    expect((await getRun(r.runId)).status).toBe('ERROR');
  });

  it('a freshness result that is not a verdict makes the run an ERROR', async () => {
    const id = await createMonitor({ name: 'Odd freshness', freshness: { sourceSql: 'SELECT 1 AS loaded' } });
    const run = await getRun(await runAndExecute(id));
    expect(run.status).toBe('ERROR');
    expect(run.statusReason).toMatch(/Freshness check \(source\): .*ready or last_loaded_at/);
  });
});

describe('editing and deleting', () => {
  it('editing the Default monitor detaches it from the project form', async () => {
    const m = await prisma.monitor.findUniqueOrThrow({ where: { id: defaultMonitorId } });
    const res = await putMonitorRoute(
      call(maintainer, body({ name: 'Default', querySetId: m.querySetId, checkSelection: m.checkSelection, schedule: { type: 'DAILY', time: '06:00' } }), 'PUT'),
      ctx({ id: defaultMonitorId }),
    );
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await prisma.monitor.findUniqueOrThrow({ where: { id: defaultMonitorId } })).toMatchObject({ syncFromProject: false, scheduleType: 'DAILY' });
  });

  it('deleting keeps the runs in the project; refused while running', async () => {
    const id = await createMonitor({ name: 'To delete' });
    const runId = await runAndExecute(id);
    const busy = await createMonitorRun(id, { trigger: 'MANUAL', onBusy: 'reject' });
    expect(busy.status).toBe('RUNNING');
    expect((await deleteMonitorRoute(call(maintainer, undefined, 'DELETE'), ctx({ id }))).status).toBe(409);
    if (busy.status === 'RUNNING') await executeRun(busy.runId);
    expect((await deleteMonitorRoute(call(maintainer, undefined, 'DELETE'), ctx({ id }))).status).toBe(204);
    expect(await getRun(runId)).toMatchObject({ monitorId: null, projectId });
    expect(await prisma.auditEvent.count({ where: { action: 'monitor.deleted', targetId: id } })).toBe(1);
  });
});

describe.skipIf(!oracleUp)('chained Oracle monitor (MR §2.3, §10)', () => {
  it('runs after its upstream with the inherited window bound as :p1/:p2', async () => {
    const ora = await prisma.connection.create({
      data: {
        projectId,
        name: 'Oracle fixture',
        label: 'Oracle fixture',
        engine: 'ORACLE',
        connectionType: 'DIRECT',
        authMethod: 'PASSWORD',
        sslMode: 'DISABLE',
        host: FIXTURES.targetOracle.host,
        port: FIXTURES.targetOracle.port,
        database: FIXTURES.targetOracle.database,
        username: FIXTURES.targetOracle.username,
        passwordEnc: encrypt(FIXTURES.targetOracle.password),
        options: FIXTURES.targetOracle.options,
        queryTimeoutSec: 60,
      },
    });
    const oraQs = await addQuerySet(
      'oracle',
      "-- @check: ora_ping\n-- @key: id\nSELECT 1 AS id, 'a' AS v WHERE {{window_start}} < {{window_end}};\n",
      "-- @check: ora_ping\n-- @key: id\nSELECT 1 AS id, 'a' AS v FROM DUAL WHERE {{window_start}} < {{window_end}};\n",
    );
    const up = await createMonitor({ name: 'Before Oracle' });
    const oracle = await createMonitor({ name: 'Oracle load check', targetConnectionId: ora.id, querySetId: oraQs, upstream: [{ monitorId: up }] });
    const w = pastHour();
    const upRun = await runAndExecute(up, { window: w });
    const chained = await prisma.run.findFirstOrThrow({ where: { monitorId: oracle, upstreamRunId: upRun } });
    await executeRun(chained.id);
    const run = await getRun(chained.id);
    expect(run, run.statusReason ?? '').toMatchObject({ status: 'PASSED', trigger: 'CHAINED' });
    expect(run.windowStart?.toISOString()).toBe(w.start);
  });
});

describe.skipIf(!oracleUp)('MR3 checkpoint: the monitors demo', () => {
  it('hourly windowed → chained Oracle load check (freshness) → end of day, all with results', async () => {
    const id = await seedMonitorsDemo();
    try {
      const monitors = await prisma.monitor.findMany({ where: { projectId: id }, select: { id: true, name: true } });
      const byName = Object.fromEntries(monitors.map((m) => [m.name, m.id]));
      expect(Object.keys(byName).sort()).toEqual(['End of day', 'Oracle load check', 'Orders (hourly)']);

      // Rerun February 2026 (the fixture orders are January–March 2026).
      const hourly = await createMonitorRun(byName['Orders (hourly)']!, { trigger: 'MANUAL', onBusy: 'reject', window: { start: new Date('2026-02-01T06:00:00Z'), end: new Date('2026-03-01T06:00:00Z') } });
      if (hourly.status !== 'RUNNING') throw new Error(hourly.status);
      await executeRun(hourly.runId);
      const h = await getRun(hourly.runId);
      expect(h.status, h.statusReason ?? '').not.toBe('ERROR');
      expect(await prisma.checkResult.findFirstOrThrow({ where: { runId: h.id } })).toMatchObject({ checkName: 'orders_in_window', sourceRowCount: 4 });

      const chained = await prisma.run.findFirstOrThrow({ where: { monitorId: byName['Oracle load check'], upstreamRunId: h.id } });
      await executeRun(chained.id);
      const o = await getRun(chained.id);
      const od = await prisma.defect.findMany({ where: { checkResult: { runId: o.id } }, select: { type: true, key: true, column: true, sourceValue: true, targetValue: true } });
      // One real finding: both databases carry the duplicate id 10 from test report 1650.
      expect(o, JSON.stringify(od)).toMatchObject({ trigger: 'CHAINED', status: 'NEEDS_REVIEW', freshnessAttempts: 1 });
      expect(od).toEqual([expect.objectContaining({ type: 'DUPLICATE_KEY', key: { id: '10' } })]);
      expect(o.windowEnd?.toISOString()).toBe('2026-03-01T06:00:00.000Z');

      const eod = await createMonitorRun(byName['End of day']!, { trigger: 'MANUAL', onBusy: 'reject' });
      if (eod.status !== 'RUNNING') throw new Error(eod.status);
      await executeRun(eod.runId);
      expect(await getRun(eod.runId)).toMatchObject({ status: 'FAILED', defectsTotal: 19, ruleSetVersion: 1, ruleSetName: 'transaction-rules' });

      // Re-seeding refreshes in place.
      expect(await seedMonitorsDemo()).toBe(id);
      expect(await prisma.monitor.count({ where: { projectId: id } })).toBe(3);
    } finally {
      await prisma.run.updateMany({ where: { projectId: id }, data: { monitorId: null } });
      await prisma.project.delete({ where: { id } });
    }
  });
});
