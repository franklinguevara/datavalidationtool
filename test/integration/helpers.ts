import net from 'node:net';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { compareResults } from '@/lib/compare';
import { withConnector, type ConnectionConfig } from '@/lib/connectors';
import { pairChecks, parseChecksFile } from '@/lib/sql-parser';

export const root = path.resolve(__dirname, '../..');
export const readFixture = (p: string) => readFileSync(path.join(root, p), 'utf8');

const base = {
  connectionType: 'DIRECT',
  authMethod: 'PASSWORD',
  sslMode: 'DISABLE',
  queryTimeoutSec: 60,
} as const;

/** Credentials of the throw-away docker-compose fixture databases (fixtures/*). */
export const FIXTURES = {
  sourcePg: {
    ...base,
    engine: 'POSTGRES',
    host: 'localhost',
    port: 5434,
    database: 'dvt_source',
    username: 'dvt_reader',
    password: 'src-Reader-pw-7f3a',
  },
  targetPg: {
    ...base,
    engine: 'POSTGRES',
    host: 'localhost',
    port: 5435,
    database: 'dvt_target',
    username: 'dvt_reader',
    password: 'tgt-Reader-pw-91c2',
  },
  targetMysql: {
    ...base,
    engine: 'MYSQL',
    sslMode: 'REQUIRE',
    host: 'localhost',
    port: 3307,
    database: 'dvt_target',
    username: 'dvt_reader',
    password: 'tgt-Mysql-pw-4b8e',
  },
  targetMssql: {
    ...base,
    engine: 'MSSQL',
    sslMode: 'REQUIRE',
    host: 'localhost',
    port: 14330,
    database: 'dvt_target',
    username: 'dvt_reader',
    password: 'Tgt-Mssql-pw-6d1f!',
  },
  /** Oracle 23ai Free (docker compose --profile oracle up -d): the test report 1650 target in Oracle. */
  targetOracle: {
    ...base,
    engine: 'ORACLE',
    sslMode: 'DISABLE',
    host: 'localhost',
    port: 15210,
    database: 'FREEPDB1',
    username: 'dvt_reader',
    password: 'Reader-Ora-pw-2026',
    options: { schema: 'DVT_OWNER' },
  },
  /** Source PG reached through the fixture-ssh bastion (DB host as seen from inside the compose network). */
  sourcePgViaSsh: {
    ...base,
    engine: 'POSTGRES',
    connectionType: 'SSH_TUNNEL',
    host: 'fixture-source-pg',
    port: 5432,
    database: 'dvt_source',
    username: 'dvt_reader',
    password: 'src-Reader-pw-7f3a',
    ssh: {
      host: 'localhost',
      port: 2222,
      username: 'dvt',
      authMethod: 'PRIVATE_KEY',
      privateKey: readFixture('fixtures/ssh/id_ed25519'),
    },
  },
} satisfies Record<string, ConnectionConfig>;

export function reachable(port: number, host = '127.0.0.1', timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

export interface CheckOutcome {
  status: 'PASS' | 'FAIL' | 'ERROR';
  sourceRowCount?: number;
  targetRowCount?: number;
  defectCount?: number;
  byType?: Record<string, number>;
  error?: string;
}

/**
 * Runs every enabled fixture check on both sides and compares (the core of the SPEC §8.1 pipeline,
 * without persistence) so connector output can be checked against fixtures/expected.json.
 */
export async function runFixtureChecks(
  source: ConnectionConfig,
  target: ConnectionConfig,
  targetChecksFile: string,
): Promise<Record<string, CheckOutcome>> {
  const pair = pairChecks(
    parseChecksFile(readFixture('fixtures/checks/source_checks.sql')),
    parseChecksFile(readFixture(`fixtures/checks/${targetChecksFile}`)),
  );
  if (pair.errors.length) throw new Error(JSON.stringify(pair.errors));
  const out: Record<string, CheckOutcome> = {};
  const opts = { timeoutMs: 30_000, maxRows: 10_000 };
  await withConnector(source, (src) =>
    withConnector(target, async (tgt) => {
      for (const check of pair.checks.filter((c) => !c.disabled)) {
        try {
          const [s, t] = await Promise.all([
            src.query(check.sourceSql, opts),
            tgt.query(check.targetSql, opts),
          ]);
          const r = compareResults(s, t, { ...check, maxDefects: 10_000 });
          out[check.name] =
            r.status === 'ERROR'
              ? { status: 'ERROR', error: r.errorMessage }
              : {
                  status: r.status,
                  sourceRowCount: r.sourceRowCount,
                  targetRowCount: r.targetRowCount,
                  defectCount: r.defectCount,
                  byType: r.defectSummary as Record<string, number>,
                };
        } catch (e) {
          out[check.name] = { status: 'ERROR', error: (e as Error).message };
        }
      }
    }),
  );
  return out;
}

export function expectedChecks(): Record<string, CheckOutcome> {
  return JSON.parse(readFixture('fixtures/expected.json')).checks;
}
