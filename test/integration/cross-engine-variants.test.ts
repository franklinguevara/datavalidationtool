import { describe, expect, it } from 'vitest';
import { withConnector, type ConnectionConfig, type DbConnector } from '@/lib/connectors';
import { runCheck, type CheckOutcome } from '@/lib/runs/check-runner';
import type { SnapshotCheck } from '@/lib/runs/snapshot';
import { pairChecks, parseChecksFile } from '@/lib/sql-parser';
import { expected, readFixtureFile, view, type CheckView, type DefectView } from '../../fixtures/cross-engine-customers/model';
import { FIXTURES } from './helpers';

/**
 * Test report 1650 §7 ("not covered by this test"): the cross-engine fixture re-run with each
 * comparison option, with the sides swapped, without a key, with a broken query, and against a
 * second table of awkward types. Real MySQL 8.4 → PostgreSQL, through the same runCheck a run uses.
 * Each variant is stated as a change to the Run 2 answer key, so it can only differ where it should.
 */
const MYSQL: ConnectionConfig = { ...FIXTURES.targetMysql, database: 'dvt_xe_source' };
const pgDb = (database: string): ConnectionConfig => ({ ...FIXTURES.targetPg, database });
const OPTS = { sourceTimeoutMs: 30_000, targetTimeoutMs: 30_000, maxRows: 10_000, maxDefects: 10_000 };

const mysqlChecks = readFixtureFile('checks/legacy_mysql_checks.sql');
const pgChecks = readFixtureFile('checks/target_postgres_checks.sql');
const run2 = expected().run2;
const FULL = 'customers_full_compare';
const COUNT = 'customers_row_count';

async function run(sourceFile: string, targetFile: string, source = MYSQL, target = pgDb(run2.target)) {
  const pair = pairChecks(parseChecksFile(sourceFile), parseChecksFile(targetFile));
  expect(pair.errors).toEqual([]);
  const out: Record<string, CheckOutcome> = {};
  await withConnector(source, (s: DbConnector) =>
    withConnector(target, async (t: DbConnector) => {
      for (const c of pair.checks) out[c.name] = await runCheck(c as unknown as SnapshotCheck, s, t, OPTS);
    }),
  );
  return out;
}

const viewOf = (o: CheckOutcome) => view(o as never) as CheckView;

/** The Run 2 answer key for the full compare, minus the defects `drop` matches. */
function run2Without(drop: (d: DefectView) => boolean): CheckView {
  const base = run2.checks[FULL];
  const defects = base.defects.filter((d) => !drop(d));
  const byType: Record<string, number> = {};
  for (const d of defects) byType[d.type] = (byType[d.type] ?? 0) + 1;
  return { ...base, byType, defects };
}

const value = (id: string, column: string) => (d: DefectView) => d.type === 'VALUE_MISMATCH' && d.key?.customer_id === id && d.column === column;
/** Adds a directive to the full compare in both files. */
const withDirective = (file: string, directive: string) => file.replace('-- @key: customer_id', `-- @key: customer_id\n${directive}`);

describe('test report 1650 §7: the customers fixture with each option (MySQL → PostgreSQL)', () => {
  it('@trim: only D8 (Portland vs "Portland ") disappears', async () => {
    const r = await run(withDirective(mysqlChecks, '-- @trim'), withDirective(pgChecks, '-- @trim'));
    expect(viewOf(r[FULL])).toEqual(run2Without(value('12', 'city')));
  });

  it('@case_insensitive: only D10 (thomas.mueller vs Thomas.Mueller) disappears', async () => {
    const r = await run(withDirective(mysqlChecks, '-- @case_insensitive'), withDirective(pgChecks, '-- @case_insensitive'));
    expect(viewOf(r[FULL])).toEqual(run2Without(value('20', 'email')));
  });

  it('@ignore: email: D6 and D10 disappear, and the duplicate key 10 is still reported', async () => {
    const r = await run(withDirective(mysqlChecks, '-- @ignore: email'), withDirective(pgChecks, '-- @ignore: email'));
    const v = viewOf(r[FULL]);
    expect(v).toEqual(run2Without((d) => d.column === 'email'));
    expect(v.defects.filter((d) => d.column === 'email')).toEqual([]);
    expect(v.byType.DUPLICATE_KEY).toBe(1);
  });

  it('column names in another case and order on the target: the same defects', async () => {
    const reordered = pgChecks.replace(
      /SELECT\n  id {13}AS customer_id,[\s\S]*?FROM customers\nORDER BY id;/,
      'SELECT country AS "COUNTRY", postal_code AS "Postal_Code", state, city AS "CITY", street_address, phone, email AS "EMAIL",\n' +
        '  last_name, first_name AS "First_Name", id AS "CUSTOMER_ID"\nFROM customers\nORDER BY id;',
    );
    expect(reordered).not.toBe(pgChecks);
    const r = await run(mysqlChecks, reordered);
    expect(viewOf(r[FULL])).toEqual(run2.checks[FULL]);
  });

  it('sides swapped (PostgreSQL → MySQL): every defect mirrors, including the duplicate key on the source side', async () => {
    const r = await run(pgChecks, mysqlChecks, pgDb(run2.target), MYSQL);
    const mirror: Record<string, string> = { MISSING_IN_TARGET: 'MISSING_IN_SOURCE', MISSING_IN_SOURCE: 'MISSING_IN_TARGET' };
    const base = run2.checks[FULL];
    const mirrored = base.defects.map((d) => ({ ...d, type: mirror[d.type] ?? d.type, sourceValue: d.targetValue, targetValue: d.sourceValue }));
    const v = viewOf(r[FULL]);
    expect(v.sourceRowCount).toBe(base.targetRowCount);
    expect(v.targetRowCount).toBe(base.sourceRowCount);
    expect([...v.defects].sort(byJson)).toEqual(mirrored.sort(byJson));
    expect(v.defects.find((d) => d.type === 'DUPLICATE_KEY')).toMatchObject({ key: { customer_id: '10' }, sourceValue: '2', targetValue: '1' });
    expect(viewOf(r[COUNT]).defects).toEqual([{ type: 'VALUE_MISMATCH', key: null, column: 'row_count', sourceValue: '24', targetValue: '25' }]);
  });

  it('without @key: rows on one side only, with counts, plus the row count difference', async () => {
    const noKey = (f: string) => f.replace('-- @key: customer_id\n', '');
    const r = await run(noKey(mysqlChecks), noKey(pgChecks));
    const o = r[FULL];
    expect(o.status).toBe('FAIL');
    const rows = (type: string) =>
      o.defects
        .filter((d) => d.type === type)
        .map((d) => `${d.row?.customer_id}×${d.count}`)
        .sort((a, b) => parseInt(a) - parseInt(b));
    const changed = ['3', '5', '12', '16', '20', '22', '24'];
    // Every changed row is a whole row missing on one side and present, changed, on the other.
    expect(rows('MISSING_IN_TARGET')).toEqual(['3', '5', '7', '12', '16', '19', '20', '21', '22', '24'].map((id) => `${id}×1`));
    expect(rows('MISSING_IN_SOURCE')).toEqual(['3', '5', '10', '12', '16', '20', '22', '24', '26'].map((id) => `${id}×1`));
    expect(changed.every((id) => rows('MISSING_IN_SOURCE').includes(`${id}×1`))).toBe(true);
    expect(o.defects.filter((d) => d.type === 'ROW_COUNT_MISMATCH')).toEqual([expect.objectContaining({ sourceValue: '25', targetValue: '24' })]);
    expect(o.defectSummary).toEqual({ ROW_COUNT_MISMATCH: 1, MISSING_IN_TARGET: 10, MISSING_IN_SOURCE: 9 });
  });

  it("a missing table on one side: that check couldn't run, the other check still compares", async () => {
    const broken = pgChecks.replace('FROM customers;', 'FROM customer;');
    expect(broken).not.toBe(pgChecks);
    const r = await run(mysqlChecks, broken);
    expect(r[COUNT]).toMatchObject({ status: 'ERROR', errorSide: 'TARGET', errorMessage: expect.stringMatching(/customer/) });
    expect(viewOf(r[FULL])).toEqual(run2.checks[FULL]);
  });

  it('a syntax error on the source side: reported against the source, nothing compared', async () => {
    const broken = mysqlChecks.replace('SELECT COUNT(*) AS row_count', 'SELECT COUNT(*) AS row_count,');
    const r = await run(broken, pgChecks);
    expect(r[COUNT]).toMatchObject({ status: 'ERROR', errorSide: 'SOURCE', defectCount: 0 });
    expect(r[FULL].status).toBe('FAIL');
  });
});

describe('test report 1650 §7: dates, time zones, booleans, decimals and NULL vs empty (MySQL → PostgreSQL)', () => {
  const types = () => run(readFixtureFile('checks/types/mysql_types.sql'), readFixtureFile('checks/types/postgres_types.sql'), MYSQL, pgDb('dvt_xe_types'));
  const diffs = (o: CheckOutcome) => o.defects.map((d) => [d.key?.id, d.column, d.sourceValue, d.targetValue]);

  it('as stored: only TINYINT(1) vs boolean and empty string vs NULL differ', async () => {
    const r = await types();
    // DATETIME = TIMESTAMP (wall clock), TIMESTAMP = TIMESTAMPTZ (the same instants written in
    // New York time, read back by a PostgreSQL database whose default zone is New York),
    // DATE = DATE, DECIMAL(10,2) 10.50 = NUMERIC 10.5, 0.00 = 0, NULL = NULL.
    expect(r.types_as_stored.status).toBe('FAIL');
    expect(diffs(r.types_as_stored)).toEqual([
      ['1', 'middle_name', '', null],
      ['1', 'is_active', '1', 'true'],
      ['2', 'is_active', '0', 'false'],
    ]);
  });

  it('booleans cast to the same representation in SQL: equal', async () => {
    expect((await types()).booleans_cast).toMatchObject({ status: 'PASS', defectCount: 0 });
  });

  it('@tolerance: 100.004 vs 100.00 passes within 0.01 and fails within 0.001', async () => {
    const r = await types();
    expect(r.credit_within_cent).toMatchObject({ status: 'PASS', defectCount: 0 });
    expect(r.credit_within_tenth_cent.status).toBe('FAIL');
    expect(diffs(r.credit_within_tenth_cent)).toEqual([['1', 'credit', '100.004', '100']]);
  });

  it('the instants really are the same (guards the fixture)', async () => {
    const sql = 'SELECT id, created_at, updated_at FROM sample_customers ORDER BY id';
    const q = { timeoutMs: 30_000, maxRows: 10 };
    const my = await withConnector(MYSQL, (c) => c.query(sql, q));
    const pg = await withConnector(pgDb('dvt_xe_types'), (c) => c.query(sql, q));
    const expectedRows = [
      [1, '2024-01-15T09:30:00.000Z', '2024-03-10T06:30:00.000Z'],
      [2, '2024-07-04T23:59:59.000Z', '2024-07-04T16:00:00.000Z'],
      [3, null, null],
    ];
    expect(my.rows.map((r) => [Number(r[0]), r[1], r[2]])).toEqual(expectedRows);
    expect(pg.rows.map((r) => [Number(r[0]), r[1], r[2]])).toEqual(expectedRows);
  });
});

const byJson = (a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
