import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { DEMO_PROJECTS, seedDemoProjects } from '@/lib/demo/seed';
import { getBoss, RUN_QUEUE, stopBoss } from '@/lib/jobs/boss';
import { deleteExpiredRuns, recoverStaleRuns, STALE_REASON } from '@/lib/jobs/maintenance';
import { requestManualRun } from '@/lib/jobs/run-now';
import { monitorScheduleKey, reconcileSchedules, syncProjectSchedules } from '@/lib/jobs/schedules';
import { handleRunJob } from '@/lib/jobs/worker';
import { createRun, OVERLAP_REASON } from '@/lib/runs/create-run';
import { executeRun } from '@/lib/runs/execute-run';
import { expected as crossEngineExpected } from '../../fixtures/cross-engine-customers/model';
import { sha256 } from '@/lib/runs/evidence';
import type { RunSnapshot } from '@/lib/runs/snapshot';
import { expectedChecks, readFixture } from './helpers';

/** The answer keys record the comparison (SPEC §16): PASS/FAIL. Without a rule set a check with differences is REVIEW (A2, D-122). */
const asComparison = (status: string) => {
  if (status === 'EXPECTED' || status === 'EXTREME') throw new Error(`unexpected tier status ${status} without a rule set`);
  return status === 'REVIEW' ? 'FAIL' : status;
};
const asTierRunStatus = (status: string) => (status === 'FAILED' ? 'NEEDS_REVIEW' : status);

/** Phase 3 checkpoint: run pipeline persisted in the app DB matches fixtures/expected.json. */
const PREFIX = 'itest-';
let ids: Record<string, string>;

function omit<T extends object, K extends keyof T>(obj: T, keys: K[]): Omit<T, K> {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
}

async function cloneProject(fromId: string, name: string, overrides: { targetPort?: number } = {}) {
  const src = await prisma.project.findUniqueOrThrow({
    where: { id: fromId },
    include: { connections: true, checks: true },
  });
  return prisma.project.create({
    data: {
      buId: src.buId,
      name: `${PREFIX}${name}-${Date.now()}`,
      scheduleType: 'MANUAL',
      cronExpressions: [],
      connections: {
        create: src.connections.map((conn) => {
          const c = omit(conn, ['id', 'projectId', 'createdAt', 'updatedAt']);
          return {
            ...c,
            options: c.options ?? undefined,
            port: c.role === 'TARGET' && overrides.targetPort ? overrides.targetPort : c.port,
          };
        }),
      },
      checks: { create: src.checks.map((c) => omit(c, ['id', 'projectId'])) },
    },
  });
}

beforeAll(async () => {
  ids = await seedDemoProjects();
});

afterAll(async () => {
  const projects = await prisma.project.findMany({
    where: { name: { startsWith: PREFIX } },
    select: { id: true },
  });
  await prisma.project.deleteMany({ where: { name: { startsWith: PREFIX } } });
  for (const p of projects) await syncProjectSchedules(p.id).catch(() => undefined);
  await stopBoss();
  await prisma.$disconnect();
});

describe('executeRun persists results that match fixtures/expected.json', () => {
  const expected = JSON.parse(readFixture('fixtures/expected.json'));
  it.each(DEMO_PROJECTS.filter((d) => !d.answerKey).map((d) => [d.name]))('%s', async (name) => {
    const created = await createRun(ids[name], 'MANUAL', 'reject');
    expect(created.status).toBe('RUNNING');
    if (created.status !== 'RUNNING') return;
    await executeRun(created.runId);

    const run = await prisma.run.findUniqueOrThrow({
      where: { id: created.runId },
      include: { results: true },
    });
    // No rule set: every difference is Review (A2, D-122), so the answer key's FAILED run needs review.
    expect(run).toMatchObject({
      status: asTierRunStatus(expected.runStatus),
      checksTotal: expected.checksTotal,
      checksPassed: expected.checksPassed,
      checksFailed: expected.checksFailed,
      checksErrored: expected.checksErrored,
      defectsTotal: expected.defectsTotal,
      statusReason: null,
    });
    expect(run.finishedAt).not.toBeNull();
    expect(run.durationMs).toBeGreaterThanOrEqual(0);

    const actual = Object.fromEntries(
      run.results.map((r) => [
        r.checkName,
        {
          status: asComparison(r.status),
          sourceRowCount: r.sourceRowCount,
          targetRowCount: r.targetRowCount,
          defectCount: r.defectCount,
          byType: r.defectSummary,
        },
      ]),
    );
    expect(actual).toEqual(expectedChecks());

    const stored = await prisma.defect.count({ where: { checkResult: { runId: run.id } } });
    expect(stored).toBe(expected.defectsTotal);
    const snapshot = run.snapshot as { checks: { name: string }[]; source: { label: string } };
    expect(snapshot.checks.map((c) => c.name)).not.toContain('legacy_disabled_check');
    expect(JSON.stringify(run.snapshot)).not.toMatch(/Reader-pw|Mysql-pw|PRIVATE KEY/);
  });
});

describe('executeRun on the test report 1650 demo matches its answer key', () => {
  it('Demo: MySQL → Postgres (test report 1650)', async () => {
    const key = crossEngineExpected().run2;
    const created = await createRun(ids['Demo: MySQL → Postgres (test report 1650)'], 'MANUAL', 'reject');
    if (created.status !== 'RUNNING') throw new Error(created.status);
    await executeRun(created.runId);
    const run = await prisma.run.findUniqueOrThrow({ where: { id: created.runId }, include: { results: true } });
    expect(run).toMatchObject({ status: 'NEEDS_REVIEW', checksTotal: 2, checksFailed: 2, defectsTotal: key.defectsTotal });
    const actual = Object.fromEntries(
      run.results.map((r) => [r.checkName, { status: asComparison(r.status), sourceRowCount: r.sourceRowCount, targetRowCount: r.targetRowCount, byType: r.defectSummary }]),
    );
    expect(actual).toEqual(
      Object.fromEntries(Object.entries(key.checks).map(([n, c]) => [n, { status: c.status, sourceRowCount: c.sourceRowCount, targetRowCount: c.targetRowCount, byType: c.byType }])),
    );
    // D-098: result columns are stored in query order on both sides.
    const full = run.results.find((r) => r.checkName === 'customers_full_compare')!;
    const columns = ['customer_id', 'first_name', 'last_name', 'email', 'phone', 'street_address', 'city', 'state', 'postal_code', 'country'];
    expect(full).toMatchObject({ sourceColumns: columns, targetColumns: columns });
    // D-100: the evidence trail in the run record (and so in the JSON export).
    const snap = run.snapshot as unknown as RunSnapshot;
    const file = readFixture('fixtures/cross-engine-customers/checks/legacy_mysql_checks.sql');
    expect(snap.source).toMatchObject({ username: 'dvt_reader', checksFile: { name: 'legacy_mysql_checks.sql', sha256: sha256(file) } });
    expect(snap.checks.map((c) => [c.name, c.description, c.sourceSqlSha256])).toEqual(snap.checks.map((c) => [c.name, expect.any(String), sha256(c.sourceSql)]));
  });
});

describe('overlap guard (SPEC §7.2)', () => {
  it('records SKIPPED for a scheduled run and rejects Run now while a run is RUNNING', async () => {
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'overlap');
    const first = await createRun(p.id, 'MANUAL', 'reject');
    expect(first.status).toBe('RUNNING');

    const scheduled = await createRun(p.id, 'SCHEDULED', 'skip');
    expect(scheduled.status).toBe('SKIPPED');
    if (scheduled.status === 'SKIPPED') {
      const skipped = await prisma.run.findUniqueOrThrow({ where: { id: scheduled.runId } });
      expect(skipped).toMatchObject({
        status: 'SKIPPED',
        statusReason: OVERLAP_REASON,
        trigger: 'SCHEDULED',
      });
    }
    const manual = await requestManualRun(p.id);
    expect(manual).toEqual({ status: 'BUSY', runningRunId: first.status === 'RUNNING' ? first.runId : '' });
  });

  it('serializes concurrent creators: exactly one RUNNING', async () => {
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'race');
    const results = await Promise.all(Array.from({ length: 5 }, () => createRun(p.id, 'SCHEDULED', 'skip')));
    expect(results.filter((r) => r.status === 'RUNNING')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'SKIPPED')).toHaveLength(4);
  });

  it('reports NOT_FOUND for an unknown project', async () => {
    expect(await createRun('no-such-project', 'MANUAL', 'reject')).toEqual({ status: 'NOT_FOUND' });
  });
});

describe('connections (team decision D-026)', () => {
  it('opens exactly one connection per database and reuses it for every check', async () => {
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'one-conn');
    // Each check counts one database's open DVT sessions and compares it with a literal 1, so PASS
    // means exactly one connection. Checks alternate sides to prove both connections are reused.
    const count = `SELECT COUNT(*) AS dvt_sessions FROM pg_stat_activity WHERE application_name = 'DVT' AND datname = current_database()`;
    const one = 'SELECT 1 AS dvt_sessions';
    await prisma.check.deleteMany({ where: { projectId: p.id } });
    await prisma.check.createMany({
      data: [0, 1, 2, 3].map((i) => ({
        projectId: p.id,
        name: `sessions_${i}`,
        sourceSql: i % 2 === 0 ? count : one,
        targetSql: i % 2 === 0 ? one : count,
        keyColumns: [],
        ignoreColumns: [],
        sortOrder: i,
      })),
    });
    const created = await createRun(p.id, 'MANUAL', 'reject');
    if (created.status !== 'RUNNING') throw new Error('expected RUNNING');
    await executeRun(created.runId);
    const run = await prisma.run.findUniqueOrThrow({
      where: { id: created.runId },
      include: { results: true },
    });
    expect(run.results.map((r) => [r.checkName, r.status]).sort()).toEqual([
      ['sessions_0', 'PASS'],
      ['sessions_1', 'PASS'],
      ['sessions_2', 'PASS'],
      ['sessions_3', 'PASS'],
    ]);
    expect(run.status).toBe('PASSED');
  });
});

describe('failures end as results, not crashes', () => {
  it('a connection failure marks the run ERROR and every check ERROR with the side', async () => {
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'conn-fail', { targetPort: 1 });
    const created = await createRun(p.id, 'MANUAL', 'reject');
    if (created.status !== 'RUNNING') throw new Error('expected RUNNING');
    await executeRun(created.runId);
    const run = await prisma.run.findUniqueOrThrow({
      where: { id: created.runId },
      include: { results: true },
    });
    expect(run.status).toBe('ERROR');
    expect(run.statusReason).toMatch(/Connection failed \(target: Connection refused/);
    expect(run.results).toHaveLength(7);
    expect(run.checksErrored).toBe(7);
    for (const r of run.results) {
      expect(r).toMatchObject({
        status: 'ERROR',
        errorSide: 'TARGET',
        errorMessage: expect.stringMatching(/^connection failed: target:/),
      });
    }
    expect(JSON.stringify(run)).not.toContain('tgt-Reader-pw-91c2');
  });

  it('a failing check does not abort the run', async () => {
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'bad-check');
    await prisma.check.updateMany({
      where: { projectId: p.id, name: 'revenue_total' },
      data: { targetSql: 'SELECT SUM(nope) AS revenue FROM orders' },
    });
    const created = await createRun(p.id, 'MANUAL', 'reject');
    if (created.status !== 'RUNNING') throw new Error('expected RUNNING');
    await executeRun(created.runId);
    const run = await prisma.run.findUniqueOrThrow({
      where: { id: created.runId },
      include: { results: true },
    });
    expect(run).toMatchObject({ status: 'ERROR', checksFailed: 6, checksErrored: 1, statusReason: null });
    expect(run.results.find((r) => r.checkName === 'revenue_total')).toMatchObject({
      status: 'ERROR',
      errorSide: 'TARGET',
      errorMessage: expect.stringMatching(/nope/),
    });
  });

  it('executeRun ignores runs that are not RUNNING', async () => {
    await expect(executeRun('does-not-exist')).resolves.toBeUndefined();
  });
});

describe('maintenance', () => {
  it('marks runs stuck in RUNNING as ERROR "worker interrupted"', async () => {
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'stale');
    const old = await prisma.run.create({
      data: {
        projectId: p.id,
        trigger: 'SCHEDULED',
        status: 'RUNNING',
        rawStatus: 'RUNNING',
        startedAt: new Date(Date.now() - 3 * 3600_000),
        snapshot: {},
      },
    });
    const fresh = await prisma.run.create({
      data: { projectId: p.id, trigger: 'MANUAL', status: 'SKIPPED', rawStatus: 'SKIPPED', snapshot: {} },
    });
    expect(await recoverStaleRuns()).toBeGreaterThanOrEqual(1);
    expect(await prisma.run.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({
      status: 'ERROR',
      statusReason: STALE_REASON,
    });
    expect((await prisma.run.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe('SKIPPED');
  });

  it('deletes runs older than the retention period with their results and defects', async () => {
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'retention');
    const old = await prisma.run.create({
      data: {
        projectId: p.id,
        trigger: 'SCHEDULED',
        status: 'FAILED',
        rawStatus: 'FAILED',
        startedAt: new Date(Date.now() - 200 * 86_400_000),
        snapshot: {},
        results: {
          create: { checkName: 'x', status: 'REVIEW', rawStatus: 'REVIEW', defects: { create: { type: 'VALUE_MISMATCH' } } },
        },
      },
    });
    const recent = await prisma.run.create({
      data: { projectId: p.id, trigger: 'MANUAL', status: 'PASSED', rawStatus: 'PASSED', snapshot: {} },
    });
    expect(await deleteExpiredRuns()).toBeGreaterThanOrEqual(1);
    expect(await prisma.run.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.checkResult.count({ where: { runId: old.id } })).toBe(0);
    expect(await prisma.run.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });
});

describe('pg-boss schedules and jobs', () => {
  it('syncs one schedule per cron expression with the project timezone, and removes them when disabled', async () => {
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'sched');
    await prisma.project.update({
      where: { id: p.id },
      data: {
        scheduleType: 'TWICE_DAILY',
        cronExpressions: ['15 6 * * *', '45 18 * * *'],
        timezone: 'America/Guatemala',
      },
    });
    await syncProjectSchedules(p.id);
    // The project is migrated: its schedule now belongs to the Default monitor (D-119).
    const m = await prisma.monitor.findFirstOrThrow({ where: { projectId: p.id }, select: { id: true } });
    const boss = await getBoss();
    const mine = async () =>
      (await boss.getSchedules(RUN_QUEUE))
        .filter((s) => s.key.startsWith(`monitor/${m.id}/`))
        .sort((a, b) => a.key.localeCompare(b.key));
    expect((await mine()).map((s) => ({ key: s.key, cron: s.cron, tz: s.timezone, data: s.data }))).toEqual([
      {
        key: monitorScheduleKey(m.id, 0),
        cron: '15 6 * * *',
        tz: 'America/Guatemala',
        data: { monitorId: m.id, trigger: 'SCHEDULED' },
      },
      {
        key: monitorScheduleKey(m.id, 1),
        cron: '45 18 * * *',
        tz: 'America/Guatemala',
        data: { monitorId: m.id, trigger: 'SCHEDULED' },
      },
    ]);

    // Fewer expressions → the extra schedule is removed.
    await prisma.project.update({
      where: { id: p.id },
      data: { scheduleType: 'DAILY', cronExpressions: ['0 6 * * *'] },
    });
    await syncProjectSchedules(p.id);
    expect((await mine()).map((s) => s.cron)).toEqual(['0 6 * * *']);

    await prisma.project.update({ where: { id: p.id }, data: { enabled: false } });
    await syncProjectSchedules(p.id);
    expect(await mine()).toEqual([]);
  });

  it('reconcile migrates projects, removes orphan and pre-monitor schedules, and recreates missing ones', async () => {
    const boss = await getBoss();
    await boss.schedule(RUN_QUEUE, '0 0 * * *', { monitorId: 'gone', trigger: 'SCHEDULED' }, { key: monitorScheduleKey('gone', 0), tz: 'UTC' });
    await boss.schedule(RUN_QUEUE, '0 0 * * *', { projectId: 'old', trigger: 'SCHEDULED' }, { key: 'project/old/0', tz: 'UTC' });
    const p = await cloneProject(ids['Demo: Postgres → Postgres'], 'reconcile');
    await prisma.project.update({
      where: { id: p.id },
      data: { scheduleType: 'EVERY_N_HOURS', cronExpressions: ['0 */4 * * *'] },
    });
    const r = await reconcileSchedules();
    expect(r.removed).toBeGreaterThanOrEqual(2);
    expect(r.migrated).toBeGreaterThanOrEqual(1);
    const m = await prisma.monitor.findFirstOrThrow({ where: { projectId: p.id }, select: { id: true, syncFromProject: true } });
    expect(m.syncFromProject).toBe(true);
    const keys = (await boss.getSchedules(RUN_QUEUE)).map((s) => s.key);
    expect(keys).not.toContain(monitorScheduleKey('gone', 0));
    expect(keys).not.toContain('project/old/0');
    expect(keys).toContain(monitorScheduleKey(m.id, 0));
  });

  it('a scheduled job creates and executes a run; a manual job executes its pre-created run', async () => {
    const p = await cloneProject(ids['Demo: Postgres → MySQL'], 'jobs');
    await handleRunJob({ projectId: p.id, trigger: 'SCHEDULED' });
    const runs = await prisma.run.findMany({ where: { projectId: p.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: 'SCHEDULED', status: 'NEEDS_REVIEW', defectsTotal: 19 });

    const queued = await requestManualRun(p.id);
    expect(queued.status).toBe('QUEUED');
    if (queued.status !== 'QUEUED') return;
    await handleRunJob({ projectId: p.id, trigger: 'MANUAL', runId: queued.runId });
    expect(await prisma.run.findUniqueOrThrow({ where: { id: queued.runId } })).toMatchObject({
      trigger: 'MANUAL',
      status: 'NEEDS_REVIEW',
    });

    // Invalid payloads and deleted projects are ignored without throwing.
    await expect(handleRunJob({ nope: true })).resolves.toBeUndefined();
    await expect(handleRunJob({ projectId: 'gone', trigger: 'SCHEDULED' })).resolves.toBeUndefined();
  });
});
