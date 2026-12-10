import { describe, expect, it } from 'vitest';
import { compareResults } from '@/lib/compare';
import { withConnector, type ConnectionConfig } from '@/lib/connectors';
import { pairChecks, parseChecksFile } from '@/lib/sql-parser';
import {
  COLUMNS,
  applyDefects,
  baselineRows,
  expected,
  readFixtureFile,
  view,
} from '../../fixtures/cross-engine-customers/model';
import { FIXTURES } from './helpers';

/**
 * docs/Test_reports/DVT-test-feedback_1650.md reproduced across engines: MySQL 8.4 `clients`
 * (source) → PostgreSQL `customers` (target), with the tester's unchanged checks files.
 * Databases come from fixtures/target-mysql/02_… and fixtures/target/02_… (docker compose up).
 */
const source: ConnectionConfig = { ...FIXTURES.targetMysql, database: 'dvt_xe_source' };
const target = (database: string): ConnectionConfig => ({ ...FIXTURES.targetPg, database });
const OPTS = { timeoutMs: 30_000, maxRows: 10_000 };

const sourceChecks = readFixtureFile('checks/legacy_mysql_checks.sql');
const targetChecks = readFixtureFile('checks/target_postgres_checks.sql');

async function runChecks(targetDb: string, targetFile = targetChecks) {
  const pair = pairChecks(parseChecksFile(sourceChecks), parseChecksFile(targetFile));
  expect(pair.errors).toEqual([]);
  const checks: Record<string, ReturnType<typeof view>> = {};
  let defectsTotal = 0;
  await withConnector(source, (src) =>
    withConnector(target(targetDb), async (tgt) => {
      for (const c of pair.checks) {
        const [s, t] = await Promise.all([src.query(c.sourceSql, OPTS), tgt.query(c.targetSql, OPTS)]);
        const r = compareResults(s, t, { ...c, maxDefects: 10_000 });
        if (r.status !== 'ERROR') defectsTotal += r.defectCount;
        checks[c.name] = view(r);
      }
    }),
  );
  return { checks, defectsTotal };
}

const key = expected();

describe('cross-engine customers fixture: MySQL → PostgreSQL (test report 1650)', () => {
  it('the databases hold the modelled data (guards the unit test against drift)', async () => {
    const sql = `SELECT ${['id', ...COLUMNS.slice(1)].join(', ')} FROM %t`;
    // Sorted here, not in SQL, so engine collation cannot reorder the two id-10 rows.
    const norm = (rows: unknown[][]) =>
      rows
        .map((r) => r.map((v) => (v === null ? null : String(v))))
        .sort((a, b) => Number(a[0]) - Number(b[0]) || (String(a[3]) < String(b[3]) ? -1 : 1));
    const model = (rows: ReturnType<typeof baselineRows>) => norm(rows);
    const mysql = await withConnector(source, (c) => c.query(sql.replace('%t', 'clients'), OPTS));
    const base = await withConnector(target(key.run1.target), (c) => c.query(sql.replace('%t', 'customers'), OPTS));
    const defects = await withConnector(target(key.run2.target), (c) => c.query(sql.replace('%t', 'customers'), OPTS));
    expect(norm(mysql.rows)).toEqual(model(baselineRows()));
    expect(norm(base.rows)).toEqual(model(baselineRows()));
    expect(norm(defects.rows)).toEqual(model(applyDefects(baselineRows())));
  });

  it('Run 1: identical data passes both checks with no defects', async () => {
    expect(await runChecks(key.run1.target)).toEqual({ checks: key.run1.checks, defectsTotal: key.run1.defectsTotal });
  });

  it('Run 2: reports exactly the answer key', async () => {
    expect(await runChecks(key.run2.target)).toEqual({ checks: key.run2.checks, defectsTotal: key.run2.defectsTotal });
  });

  it('F1: target ORDER BY id DESC gives the same defects as ASC', async () => {
    const desc = targetChecks.replace(/ORDER BY id;/, 'ORDER BY id DESC;');
    expect(desc).not.toBe(targetChecks);
    expect(await runChecks(key.run2.target, desc)).toEqual(await runChecks(key.run2.target));
  });
});
