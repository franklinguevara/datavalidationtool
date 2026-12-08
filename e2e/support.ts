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

/** A project on the docker-compose fixtures (source PG → target PG), created through the API. */
export async function createProject(request: APIRequestContext, userId: string, buId: string, name: string, checks?: string[]): Promise<string> {
  const r = await call<{ id: string }>(request, userId, 'POST', '/api/projects', {
    buId,
    name,
    timezone: 'UTC',
    schedule: { type: 'MANUAL' },
    source: { connection: fixtureConn(5434, 'dvt_source', 'src-Reader-pw-7f3a', 'Source'), sqlFile: { fileName: 'source.sql', content: checksFrom('fixtures/checks/source_checks.sql', checks) } },
    target: { connection: fixtureConn(5435, 'dvt_target', 'tgt-Reader-pw-91c2', 'Target'), sqlFile: { fileName: 'target.sql', content: checksFrom('fixtures/checks/target_checks.sql', checks) } },
  });
  return r.id;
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
