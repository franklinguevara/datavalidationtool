import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { withConnector, type ConnectionConfig } from '@/lib/connectors';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { getRun } from '@/lib/repos/projects';
import { NO_WINDOW_MESSAGE } from '@/lib/runs/check-runner';
import { createRun } from '@/lib/runs/create-run';
import { executeRun } from '@/lib/runs/execute-run';
import { bindWindow, type Engine } from '@/lib/windows';
import { FIXTURES, readFixture, reachable } from './helpers';
import { as, createUser } from './personas';

/**
 * Time windows (SPEC_MONITORS_AND_RULES §2.4, A6): `{{window_start}}`/`{{window_end}}` bound as real
 * parameters on every engine, the window taken from the project's schedule at run start.
 */
const mssqlUp = await reachable(14330);
const oracleUp = await reachable(15210);
const Q = { timeoutMs: 30_000, maxRows: 10_000 };
const tag = randomUUID().slice(0, 8);

// Orders 4 (2026-02-02 14:00:00) and 5 (2026-02-10 16:45:00): start is inclusive, end exclusive.
const BOUNDARY = { start: new Date('2026-02-02T14:00:00Z'), end: new Date('2026-02-10T16:45:00Z') };
const ORDERS_SQL = 'SELECT COUNT(*) AS n FROM orders WHERE created_at >= {{window_start}} AND created_at < {{window_end}}';

describe('connectors bind the window as parameters', () => {
  const cases: [string, ConnectionConfig, string, boolean][] = [
    ['PostgreSQL', FIXTURES.sourcePg, ORDERS_SQL, true],
    ['MySQL', FIXTURES.targetMysql, ORDERS_SQL, true],
    ['SQL Server', FIXTURES.targetMssql, ORDERS_SQL.replace('FROM orders', 'FROM dbo.orders'), mssqlUp],
  ];
  it.each(cases)('%s: start inclusive, end exclusive, exact wall clock', async (_n, config, sql, up) => {
    if (!up) return;
    const bound = bindWindow(sql, config.engine as Engine, BOUNDARY, 'UTC');
    expect(bound.sql).not.toContain('{{');
    expect(bound.sql).not.toContain('2026');
    const r = await withConnector(config, (c) => c.query(bound.sql, { ...Q, params: bound.params }));
    expect(r.rows).toEqual([['1']]); // order 4 only
    // One second earlier on both ends: order 5 is in, order 4 still in.
    const wider = bindWindow(sql, config.engine as Engine, { start: new Date('2026-02-02T13:59:59Z'), end: new Date('2026-02-10T16:45:01Z') }, 'UTC');
    expect((await withConnector(config, (c) => c.query(wider.sql, { ...Q, params: wider.params }))).rows).toEqual([['2']]);
  });

  it('SQL Server: the wall clock is in the project timezone', async () => {
    if (!mssqlUp) return;
    // 2026-02-02 14:00 in Chicago (CST, UTC−6) is 20:00Z.
    const w = { start: new Date('2026-02-02T20:00:00Z'), end: new Date('2026-02-02T20:00:01Z') };
    const bound = bindWindow(ORDERS_SQL.replace('FROM orders', 'FROM dbo.orders'), 'MSSQL', w, 'America/Chicago');
    expect(bound.params).toEqual(['2026-02-02 14:00:00', '2026-02-02 14:00:01']);
    expect((await withConnector(FIXTURES.targetMssql, (c) => c.query(bound.sql, { ...Q, params: bound.params }))).rows).toEqual([['1']]);
  });

  it.skipIf(!oracleUp)('Oracle: TIMESTAMP and DATE columns, whatever the Node time zone', async () => {
    // sample_customers: id 1 created_at 2024-01-15 09:30:00, id 2 birth_date 1985-12-31 18:45:00 (DATE).
    const ts = bindWindow('SELECT COUNT(*) AS n FROM sample_customers WHERE created_at >= {{window_start}} AND created_at < {{window_end}}', 'ORACLE', { start: new Date('2024-01-15T09:30:00Z'), end: new Date('2024-01-15T09:30:01Z') }, 'UTC');
    expect(ts.sql).toContain(':p1');
    expect((await withConnector(FIXTURES.targetOracle, (c) => c.query(ts.sql, { ...Q, params: ts.params }))).rows).toEqual([['1']]);
    const late = bindWindow('SELECT COUNT(*) AS n FROM sample_customers WHERE created_at >= {{window_start}}', 'ORACLE', { start: new Date('2024-01-15T09:30:01Z'), end: new Date('2030-01-01T00:00:00Z') }, 'UTC');
    expect((await withConnector(FIXTURES.targetOracle, (c) => c.query(late.sql, { ...Q, params: late.params }))).rows).toEqual([['1']]); // id 2 only
    const date = bindWindow('SELECT COUNT(*) AS n FROM sample_customers WHERE birth_date >= {{window_start}} AND birth_date < {{window_end}}', 'ORACLE', { start: new Date('1985-12-31T18:45:00Z'), end: new Date('1985-12-31T18:45:01Z') }, 'UTC');
    expect((await withConnector(FIXTURES.targetOracle, (c) => c.query(date.sql, { ...Q, params: date.params }))).rows).toEqual([['1']]);
  });

  it('PostgreSQL: offset strings work for timestamp (project wall clock) and timestamptz (exact instant)', async () => {
    // Window instants 2026-02-02T14:00:01Z – 2026-02-10T16:45:01Z, project zone America/Chicago (UTC−6):
    // bound as '2026-02-02 08:00:01-06:00' / '2026-02-10 10:45:01-06:00'.
    const w = { start: new Date('2026-02-02T14:00:01Z'), end: new Date('2026-02-10T16:45:01Z') };
    const ids = async (sql: string) => {
      const b = bindWindow(sql, 'POSTGRES', w, 'America/Chicago');
      expect(b.params).toEqual(['2026-02-02 08:00:01-06:00', '2026-02-10 10:45:01-06:00']);
      return (await withConnector(FIXTURES.sourcePg, (c) => c.query(b.sql, { ...Q, params: b.params }))).rows.map((r) => r[0]);
    };
    // TIMESTAMP column: the offset is dropped, so the Chicago wall clock applies (08:00:01–10:45:01) → order 4.
    expect(await ids('SELECT order_id FROM orders WHERE created_at >= {{window_start}} AND created_at < {{window_end}} ORDER BY 1')).toEqual(['4']);
    // MySQL with the same Chicago window (plain wall-clock strings) selects the same order.
    const my = bindWindow('SELECT order_id FROM orders WHERE created_at >= {{window_start}} AND created_at < {{window_end}} ORDER BY 1', 'MYSQL', w, 'America/Chicago');
    expect(my.params).toEqual(['2026-02-02 08:00:01', '2026-02-10 10:45:01']);
    expect((await withConnector(FIXTURES.targetMysql, (c) => c.query(my.sql, { ...Q, params: my.params }))).rows.map((r) => String(r[0]))).toEqual(['4']);
    // timestamptz from the stored Chicago wall clock: the same instants as the TIMESTAMP comparison → order 4.
    expect(await ids("SELECT order_id FROM orders WHERE created_at AT TIME ZONE 'America/Chicago' >= {{window_start}} AND created_at AT TIME ZONE 'America/Chicago' < {{window_end}} ORDER BY 1")).toEqual(['4']);
    // timestamptz expression (stored values read as UTC instants): exact instants → order 5 (16:45Z), not 4 (14:00Z).
    expect(await ids("SELECT order_id FROM orders WHERE created_at AT TIME ZONE 'UTC' >= {{window_start}} AND created_at AT TIME ZONE 'UTC' < {{window_end}} ORDER BY 1")).toEqual(['5']);
  });

  it('a query using only {{window_end}} binds one parameter', async () => {
    const b = bindWindow('SELECT COUNT(*) AS n FROM orders WHERE created_at < {{window_end}}', 'MYSQL', BOUNDARY, 'UTC');
    expect(b.params).toHaveLength(1);
    expect((await withConnector(FIXTURES.targetMysql, (c) => c.query(b.sql, { ...Q, params: b.params }))).rows).toEqual([['4']]); // orders 1–4
  });

  it('a bound value is data, never SQL', async () => {
    const r = await withConnector(FIXTURES.sourcePg, (c) => c.query('SELECT $1::text AS v', { ...Q, params: ["'; DROP TABLE orders; --"] }));
    expect(r.rows).toEqual([["'; DROP TABLE orders; --"]]);
  });
});

describe('runs bind the previous interval of the schedule (fixtures/checks/window)', () => {
  let buId = '';
  let user = '';
  const projects: Record<string, string> = {};
  const SOURCE = readFixture('fixtures/checks/window/source_window_checks.sql');
  const targets: [string, ConnectionConfig, string, boolean][] = [
    ['PG → PG', FIXTURES.targetPg, 'fixtures/checks/window/target_window_checks.sql', true],
    ['PG → MySQL', FIXTURES.targetMysql, 'fixtures/checks/window/target_window_checks.mysql.sql', true],
    ['PG → SQL Server', FIXTURES.targetMssql, 'fixtures/checks/window/target_window_checks.mssql.sql', mssqlUp],
  ];

  const create = async (name: string, target: ConnectionConfig, targetFile: string, schedule: unknown) => {
    const res = await createProjectRoute(
      new Request('http://dvt.test/api', {
        method: 'POST',
        headers: as(user, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          buId,
          name: `${name} ${tag}`,
          timezone: 'UTC',
          schedule,
          source: { connection: { ...FIXTURES.sourcePg, label: 'Src' }, sqlFile: { fileName: 'source.sql', content: SOURCE } },
          target: { connection: { ...target, label: 'Tgt' }, sqlFile: { fileName: 'target.sql', content: readFixture(targetFile) } },
        }),
      }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()).id as string;
  };
  const runAt = async (projectId: string, now: Date) => {
    const created = await createRun(projectId, 'MANUAL', 'reject', undefined, { windowAt: now });
    if (created.status !== 'RUNNING') throw new Error(`run not started: ${created.status}`);
    await executeRun(created.runId);
    return created.runId;
  };
  const result = (runId: string, checkName: string) => prisma.checkResult.findFirstOrThrow({ where: { runId, checkName }, include: { defects: true } });

  beforeAll(async () => {
    buId = (await prisma.businessUnit.create({ data: { name: `Windows ${tag}`, slug: `windows-${tag}` } })).id;
    user = await createUser(`Windows Maintainer ${tag}`);
    await prisma.buMembership.create({ data: { buId, userId: user, role: 'MAINTAINER' } });
    for (const [name, target, file, up] of targets) if (up) projects[name] = await create(name, target, file, { type: 'DAILY', time: '00:30' });
    projects.manual = await create('manual', FIXTURES.targetPg, 'fixtures/checks/window/target_window_checks.sql', { type: 'MANUAL' });
  }, 120_000);

  afterAll(async () => {
    const ids = Object.values(projects);
    await prisma.project.deleteMany({ where: { id: { in: ids } } });
    for (const id of ids) await syncProjectSchedules(id).catch(() => undefined);
    await prisma.auditEvent.deleteMany({ where: { buId } });
    await prisma.businessUnit.deleteMany({ where: { id: buId } });
    await prisma.user.deleteMany({ where: { id: user } });
    await stopBoss();
    await prisma.$disconnect();
  });

  it.each(targets)('%s: a window with matching orders passes; one with a missing order fails', async (name, _t, _f, up) => {
    if (!up) return;
    // DAILY 00:30 UTC, run at 2026-02-19 00:45 → window = 2026-02-18 (order 6: 125.75 vs 125.755).
    const feb = await runAt(projects[name], new Date('2026-02-19T00:45:00Z'));
    const report = await getRun(feb);
    expect(report?.window).toEqual({ start: '2026-02-18T00:00:00.000Z', end: '2026-02-19T00:00:00.000Z' });
    expect(await result(feb, 'orders_in_window')).toMatchObject({ status: 'PASS', errorMessage: null, sourceRowCount: 1, targetRowCount: 1, defectCount: 0 });

    // Run at 2026-03-29 00:45 → window = 2026-03-28: order 12 (33.33) is missing in the target.
    const mar = await runAt(projects[name], new Date('2026-03-29T00:45:00Z'));
    expect((await getRun(mar))?.window).toEqual({ start: '2026-03-28T00:00:00.000Z', end: '2026-03-29T00:00:00.000Z' });
    const r = await result(mar, 'orders_in_window');
    expect(r).toMatchObject({ status: 'REVIEW', defectCount: 2 });
    const byColumn = Object.fromEntries(r.defects.map((d) => [d.column, [d.sourceValue, d.targetValue]]));
    expect(byColumn.orders).toEqual(['1', '0']);
    expect(Number(byColumn.revenue![0])).toBe(33.33);
    expect(Number(byColumn.revenue![1])).toBe(0);
    // The check without placeholders runs exactly as before (10 vs 9 customers).
    expect(await result(mar, 'customers_row_count')).toMatchObject({ status: 'REVIEW', defectCount: 1 });
  }, 120_000);

  it('a Chicago DAILY schedule: PG and MySQL both bind the Chicago calendar day and see the same orders', async () => {
    const id = await create('chicago', FIXTURES.targetMysql, 'fixtures/checks/window/target_window_checks.mysql.sql', { type: 'DAILY', time: '00:30' });
    projects.chicago = id;
    await prisma.project.update({ where: { id }, data: { timezone: 'America/Chicago' } });
    // 2026-02-19 01:45 CST → window = 2026-02-18 00:00–24:00 Chicago (06:00Z–06:00Z): order 6 (08:00) on both sides.
    const runId = await runAt(id, new Date('2026-02-19T07:45:00Z'));
    expect((await getRun(runId))?.window).toEqual({ start: '2026-02-18T06:00:00.000Z', end: '2026-02-19T06:00:00.000Z' });
    expect(await result(runId, 'orders_in_window')).toMatchObject({ status: 'PASS', errorMessage: null, defectCount: 0 });
  }, 120_000);

    it('a MANUAL project has no window: placeholder checks are ERROR with a clear message, others run', async () => {
    const runId = await runAt(projects.manual, new Date('2026-03-29T00:45:00Z'));
    expect((await getRun(runId))?.window).toBeNull();
    expect(await result(runId, 'orders_in_window')).toMatchObject({ status: 'ERROR', errorMessage: NO_WINDOW_MESSAGE });
    expect(NO_WINDOW_MESSAGE).toBe('This check uses {{window_start}}/{{window_end}}, but this run has no window (give the monitor a window or run it with a custom window)');
    expect(await result(runId, 'customers_row_count')).toMatchObject({ status: 'REVIEW', defectCount: 1 });
    expect(await prisma.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({ status: 'ERROR', checksErrored: 1 });
  }, 120_000);
});
