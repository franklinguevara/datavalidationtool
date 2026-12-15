import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type APIRequestContext, type Browser, type BrowserContext } from '@playwright/test';
import { Client } from 'pg';
import { e2eDatabaseUrl } from './env';

export const TEST_USER_HEADER = 'x-dvt-test-user';
const directory = JSON.parse(readFileSync('e2e/directory.json', 'utf8')) as { tenantId: string; users: { id: string; displayName: string }[] };
const oid = (name: string) => directory.users.find((u) => u.displayName === name)!.id;
export const PEOPLE = {
  owner: { name: 'Olivia Owner', oid: oid('Olivia Owner') },
  admin: { name: 'Adam Admin', oid: oid('Adam Admin') },
  maintainer: { name: 'Mara Maintainer', oid: oid('Mara Maintainer') },
  reader: { name: 'Rafa Reader', oid: oid('Rafa Reader') },
  newOwner: { name: 'Nora Newowner', oid: oid('Nora Newowner') },
};

export async function sql<T = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const c = new Client({ connectionString: e2eDatabaseUrl() });
  await c.connect();
  try {
    return (await c.query(text, values)).rows as T[];
  } finally {
    await c.end();
  }
}

/** The Entra System Admin (seeded directly: there is no UI to create the first one). */
export async function systemAdmin(): Promise<string> {
  const existing = await sql<{ id: string }>(`SELECT id FROM "user" WHERE "isSystemAdmin" AND "authType" = 'ENTRA'`);
  if (existing[0]) return existing[0].id;
  const id = randomUUID();
  await sql(
    `INSERT INTO "user" (id, name, email, "updatedAt", "authType", "entraOid", "entraTenantId", status, "isSystemAdmin")
     VALUES ($1, 'Cora CIO', 'cora.cio@e2e.test', now(), 'ENTRA', $2, $3, 'ACTIVE', true)`,
    [id, randomUUID(), directory.tenantId],
  );
  return id;
}

export async function userIdByOid(entraOid: string): Promise<string> {
  const rows = await sql<{ id: string }>(`SELECT id FROM "user" WHERE "entraOid" = $1`, [entraOid]);
  if (!rows[0]) throw new Error(`no DVT user for ${entraOid}`);
  return rows[0].id;
}

/** A browser context acting as a DVT user (test-only auth bypass). */
export function actAs(browser: Browser, userId: string): Promise<BrowserContext> {
  return browser.newContext({ extraHTTPHeaders: { [TEST_USER_HEADER]: userId } });
}

export async function call<T = unknown>(request: APIRequestContext, userId: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await request.fetch(path, { method, headers: { [TEST_USER_HEADER]: userId }, data: body });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return (res.status() === 204 ? null : await res.json()) as T;
}

const fixtureConn = (port: number, database: string, password: string, label: string) => ({
  label,
  engine: 'POSTGRES',
  connectionType: 'DIRECT',
  authMethod: 'PASSWORD',
  sslMode: 'DISABLE',
  queryTimeoutSec: 60,
  host: 'localhost',
  port,
  database,
  username: 'dvt_reader',
  password,
});

/** The `-- @check: name` blocks of a fixture checks file (all when `names` is omitted). */
export function checksFrom(file: string, names?: string[]): string {
  const blocks = readFileSync(file, 'utf8').split(/(?=^-- @check:)/m).filter((b) => b.startsWith('-- @check:'));
  return blocks.filter((b) => !names || names.includes(/^-- @check:\s*(\S+)/.exec(b)![1])).join('\n');
}

type Side = { connection: { label: string } & Record<string, unknown>; sqlFile: { fileName: string; content: string } };

/**
 * A workspace built through the API the way a person builds one (MR §12.2): an empty project, the
 * two connections (named after their labels), a "Default" query set and a manual "Default" monitor.
 */
export async function buildWorkspace(request: APIRequestContext, userId: string, spec: { buId: string; name: string; source: Side; target: Side; rulesYaml?: string }): Promise<string> {
  const { id } = await call<{ id: string }>(request, userId, 'POST', '/api/projects', { buId: spec.buId, name: spec.name, timezone: 'UTC' });
  const conn = (side: Side) => call<{ id: string }>(request, userId, 'POST', `/api/projects/${id}/connections`, { name: side.connection.label, connection: side.connection });
  const source = await conn(spec.source);
  const target = await conn(spec.target);
  const querySet = await call<{ id: string }>(request, userId, 'POST', `/api/projects/${id}/query-sets`, { name: 'Default', sourceFile: spec.source.sqlFile, targetFile: spec.target.sqlFile });
  const ruleSet = spec.rulesYaml
    ? await call<{ id: string }>(request, userId, 'POST', `/api/projects/${id}/rule-sets`, { name: /^name:\s*(.+)$/m.exec(spec.rulesYaml)?.[1]?.trim() ?? 'Rules', yaml: spec.rulesYaml })
    : null;
  await call(request, userId, 'POST', `/api/projects/${id}/monitors`, { name: 'Default', sourceConnectionId: source.id, targetConnectionId: target.id, querySetId: querySet.id, ruleSetId: ruleSet?.id ?? null, timezone: 'UTC' });
  return id;
}

/** A workspace on the docker-compose fixtures: source PG → target PG with the fixture checks (or some of them). */
export function createProject(request: APIRequestContext, userId: string, buId: string, name: string, checks?: string[], rulesYaml?: string): Promise<string> {
  return buildWorkspace(request, userId, {
    buId,
    name,
    rulesYaml,
    source: { connection: fixtureConn(5434, 'dvt_source', 'src-Reader-pw-7f3a', 'Source'), sqlFile: { fileName: 'source.sql', content: checksFrom('fixtures/checks/source_checks.sql', checks) } },
    target: { connection: fixtureConn(5435, 'dvt_target', 'tgt-Reader-pw-91c2', 'Target'), sqlFile: { fileName: 'target.sql', content: checksFrom('fixtures/checks/target_checks.sql', checks) } },
  });
}

type RunRow = { id: string; status: string };

/** Starts a run (API) and waits for the worker to finish it. */
export async function runAndWait(request: APIRequestContext, userId: string, projectId: string): Promise<RunRow> {
  const started = await call<{ runId: string }>(request, userId, 'POST', `/api/projects/${projectId}/runs`);
  return waitForRun(request, userId, projectId, started.runId);
}

export async function waitForRun(request: APIRequestContext, userId: string, projectId: string, runId?: string): Promise<RunRow> {
  let run: RunRow | undefined;
  await expect
    .poll(
      async () => {
        const { runs } = await call<{ runs: RunRow[] }>(request, userId, 'GET', `/api/projects/${projectId}/runs`);
        run = runId ? runs.find((r) => r.id === runId) : runs[0];
        return run?.status ?? 'NONE';
      },
      { timeout: 90_000, intervals: [1000] },
    )
    .not.toMatch(/^(RUNNING|NONE)$/);
  return run!;
}
