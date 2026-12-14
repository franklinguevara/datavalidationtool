import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { call, checksFrom, createProject, PEOPLE, runAndWait, sql, systemAdmin, userIdByOid } from '../support';

export interface Demo {
  sys: string;
  owner: string;
  maintainer: string;
  reader: string;
  bu: { id: string; slug: string };
  emptyBu: { id: string; slug: string };
  failing: string;
  failingRun: string;
  passing: string;
  passingRun: string;
  broken: string;
  brokenRun: string;
  running: string;
  runningRun: string;
  view: string;
}

const connectionId = async (request: APIRequestContext, userId: string, projectId: string, name: string) =>
  (await call<{ connections: { id: string; name: string }[] }>(request, userId, 'GET', `/api/projects/${projectId}/connections`)).connections.find((c) => c.name === name)!.id;
const querySetId = async (request: APIRequestContext, userId: string, projectId: string) =>
  (await call<{ querySets: { id: string }[] }>(request, userId, 'GET', `/api/projects/${projectId}/query-sets`)).querySets[0].id;

/** Demo data for screenshots: one BU with failing, passing, erroring and running projects; one empty BU. */
export async function seedDemo(request: APIRequestContext): Promise<Demo> {
  const sys = await systemAdmin();
  const bu = await call<{ id: string; slug: string }>(request, sys, 'POST', '/api/bus', { name: 'Finance', description: 'Finance systems migration', owner: { entraOid: PEOPLE.owner.oid } });
  const emptyBu = await call<{ id: string; slug: string }>(request, sys, 'POST', '/api/bus', { name: 'Operations', owner: { entraOid: PEOPLE.owner.oid } });
  const owner = await userIdByOid(PEOPLE.owner.oid);
  await call(request, owner, 'POST', `/api/bus/${bu.id}/members`, { entraOid: PEOPLE.maintainer.oid, role: 'MAINTAINER' });
  await call(request, owner, 'POST', `/api/bus/${bu.id}/members`, { entraOid: PEOPLE.admin.oid, role: 'ADMIN' });
  const maintainer = await userIdByOid(PEOPLE.maintainer.oid);

  const failing = await createProject(request, maintainer, bu.id, 'Finance GL migration');
  const failingRun = (await runAndWait(request, maintainer, failing)).id;
  const passing = await createProject(request, maintainer, bu.id, 'Customer master', ['customers_row_count']);
  // Same database on both sides: every check passes.
  await call(request, maintainer, 'PUT', `/api/connections/${await connectionId(request, maintainer, passing, 'Target')}`, {
    name: 'Target',
    connection: { label: 'Target', engine: 'POSTGRES', connectionType: 'DIRECT', authMethod: 'PASSWORD', sslMode: 'DISABLE', queryTimeoutSec: 60, host: 'localhost', port: 5434, database: 'dvt_source', username: 'dvt_reader', password: 'src-Reader-pw-7f3a' },
  });
  await call(request, maintainer, 'PUT', `/api/query-sets/${await querySetId(request, maintainer, passing)}`, {
    targetFile: { fileName: 'target.sql', content: checksFrom('fixtures/checks/source_checks.sql', ['customers_row_count']) },
  });
  const passingRun = (await runAndWait(request, maintainer, passing)).id;
  const broken = await createProject(request, maintainer, bu.id, 'Payroll archive', ['revenue_total']);
  await call(request, maintainer, 'PUT', `/api/connections/${await connectionId(request, maintainer, broken, 'Target')}`, {
    name: 'Target',
    connection: { label: 'Legacy payroll', engine: 'POSTGRES', connectionType: 'DIRECT', authMethod: 'PASSWORD', sslMode: 'DISABLE', queryTimeoutSec: 5, host: '127.0.0.1', port: 1, database: 'payroll', username: 'dvt_reader', password: 'not-used-here' },
  });
  const brokenRun = (await runAndWait(request, maintainer, broken)).id;
  const running = await createProject(request, maintainer, bu.id, 'Inventory sync', ['orders_by_month']);
  const runningRun = randomUUID();
  await sql(`INSERT INTO "Run" (id, "projectId", trigger, status, "rawStatus", snapshot, "startedAt", "checksTotal") VALUES ($1, $2, 'MANUAL', 'RUNNING', 'RUNNING', '{}', now(), 12)`, [runningRun, running]);

  await call(request, owner, 'POST', `/api/bus/${bu.id}/members`, { entraOid: PEOPLE.reader.oid, role: 'READER', projectIds: [failing] });
  const reader = await userIdByOid(PEOPLE.reader.oid);
  const view = (await call<{ id: string }>(request, maintainer, 'POST', `/api/bus/${bu.id}/views`, { name: 'Weekly status', description: 'All Finance projects, last 7 days', definition: { projectIds: 'ALL', timeRange: { kind: 'relative', last: '7d' } } })).id;
  return { sys, owner, maintainer, reader, bu, emptyBu, failing, failingRun, passing, passingRun, broken, brokenRun, running, runningRun, view };
}
