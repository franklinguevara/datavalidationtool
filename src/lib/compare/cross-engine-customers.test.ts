import { describe, expect, it } from 'vitest';
import { pairChecks, parseChecksFile, type PairedCheck } from '@/lib/sql-parser';
import {
  COLUMNS,
  applyDefects,
  baselineRows,
  expected,
  readFixtureFile,
  view,
  type Row,
} from '../../../fixtures/cross-engine-customers/model';
import { compareResults } from './compare';
import type { ResultSet } from './types';

/**
 * Regression test from docs/Test_reports/DVT-test-feedback_1650.md (sections 4–5, appendices A–B):
 * the tester's real checks files, parsed and paired as DVT does, compared over the fixture data.
 * Engine output is modelled as the drivers return it: MySQL COUNT(*) as a number, PostgreSQL
 * count(*) (bigint) as a string. test/integration/cross-engine-customers.test.ts runs the same
 * answer key through the real MySQL and PostgreSQL connectors.
 */
const pair = pairChecks(
  parseChecksFile(readFixtureFile('checks/legacy_mysql_checks.sql')),
  parseChecksFile(readFixtureFile('checks/target_postgres_checks.sql')),
);
const check = (name: string) => pair.checks.find((c) => c.name === name)!;

const source = baselineRows();
const byId = (rows: Row[], dir: 1 | -1) => [...rows].sort((a, b) => dir * (a[0] - b[0]));

/** What each check's query returns on one side, given that side's table rows. */
function resultOf(c: PairedCheck, rows: Row[], countAs: (n: number) => unknown): ResultSet {
  if (c.name === 'customers_row_count') return { columns: [{ name: 'row_count' }], rows: [[countAs(rows.length)]] };
  return { columns: COLUMNS.map((name) => ({ name })), rows };
}

function run(target: Row[]) {
  const out: Record<string, ReturnType<typeof view>> = {};
  let total = 0;
  for (const c of pair.checks) {
    const r = compareResults(resultOf(c, source, (n) => n), resultOf(c, target, String), { ...c, maxDefects: 10_000 });
    if (r.status !== 'ERROR') total += r.defectCount;
    out[c.name] = view(r);
  }
  return { checks: out, defectsTotal: total };
}

function fullCompare(r: ReturnType<typeof run>) {
  const c = r.checks.customers_full_compare;
  if ('error' in c) throw new Error(c.error);
  return c;
}

describe('cross-engine customers fixture (test report 1650)', () => {
  const key = expected();

  it('pairs the checks by @check name across different table names, with the report options', () => {
    expect(pair.errors).toEqual([]);
    expect(pair.checks.map((c) => c.name).sort()).toEqual(['customers_full_compare', 'customers_row_count']);
    const full = check('customers_full_compare');
    expect(full.sourceSql).toMatch(/FROM clients/);
    expect(full.targetSql).toMatch(/FROM customers/);
    expect(full).toMatchObject({
      keyColumns: ['customer_id'],
      ignoreColumns: [],
      tolerance: '0',
      trim: false,
      caseInsensitive: false,
    });
    expect(check('customers_row_count').keyColumns).toEqual([]);
  });

  it('parses the 25 baseline customers, UTF-8 and quotes intact', () => {
    expect(source).toHaveLength(25);
    expect(source.find((r) => r[0] === 4)?.[2]).toBe("O'Connor");
    expect(source.find((r) => r[0] === 13)?.slice(1, 3)).toEqual(['María José', 'Hernández']);
  });

  it('Run 1: identical data passes both checks with no defects', () => {
    expect(run(byId(source, 1))).toEqual({ checks: key.run1.checks, defectsTotal: key.run1.defectsTotal });
  });

  it('Run 2: reports exactly the answer key (13 injected defects, no false positives)', () => {
    expect(run(byId(applyDefects(source), 1))).toEqual({ checks: key.run2.checks, defectsTotal: key.run2.defectsTotal });
  });

  it('F1: the defect set does not depend on target row order (ORDER BY id ASC vs DESC)', () => {
    const target = applyDefects(source);
    const asc = run(byId(target, 1));
    const desc = run(byId(target, -1));
    expect(desc).toEqual(asc);
    // Also with the two id-10 rows swapped while the rest stays ascending.
    const swapped = byId(target, 1);
    const i = swapped.findIndex((r) => r[0] === 10);
    [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
    expect(run(swapped)).toEqual(asc);
  });

  it('F1: the duplicated key gives one DUPLICATE_KEY with both counts and no VALUE_MISMATCH', () => {
    const r = fullCompare(run(byId(applyDefects(source), 1)));
    const forKey10 = r.defects.filter((d) => d.key?.customer_id === '10');
    expect(forKey10).toEqual([
      { type: 'DUPLICATE_KEY', key: { customer_id: '10' }, column: null, sourceValue: '1', targetValue: '2' },
    ]);
  });

  it('F2: the keyed check reports row counts as figures, not as a ROW_COUNT_MISMATCH defect', () => {
    const r = fullCompare(run(byId(applyDefects(source), 1)));
    expect(r).toMatchObject({ sourceRowCount: 25, targetRowCount: 24 });
    expect(r.byType.ROW_COUNT_MISMATCH).toBeUndefined();
  });

  it('F12: orders defects by type, then key (numerically), then column, whatever the row order', () => {
    const order = (target: Row[]) => {
      const r = compareResults(resultOf(check('customers_full_compare'), source, (n) => n), resultOf(check('customers_full_compare'), target, String), {
        ...check('customers_full_compare'),
        maxDefects: 10_000,
      });
      if (r.status === 'ERROR') throw new Error(r.errorMessage);
      return r.defects.map((d) => `${d.type} ${d.key?.customer_id}${d.column ? ` ${d.column}` : ''}`);
    };
    const target = applyDefects(source);
    expect(order(byId(target, 1))).toEqual([
      'MISSING_IN_TARGET 7',
      'MISSING_IN_TARGET 19',
      'MISSING_IN_TARGET 21',
      'MISSING_IN_SOURCE 26',
      'DUPLICATE_KEY 10',
      'VALUE_MISMATCH 3 email',
      'VALUE_MISMATCH 5 phone',
      'VALUE_MISMATCH 12 city',
      'VALUE_MISMATCH 16 last_name',
      'VALUE_MISMATCH 20 email',
      'VALUE_MISMATCH 22 postal_code',
      'VALUE_MISMATCH 24 city',
      'VALUE_MISMATCH 24 state',
    ]);
    // The same order with both sides shuffled.
    const shuffle = (rows: Row[]) => [...rows].sort((a, b) => ((a[0] * 7919) % 31) - ((b[0] * 7919) % 31) || a[0] - b[0]);
    const r = compareResults(
      resultOf(check('customers_full_compare'), shuffle(source), (n) => n),
      resultOf(check('customers_full_compare'), shuffle(target), String),
      { ...check('customers_full_compare'), maxDefects: 10_000 },
    );
    if (r.status === 'ERROR') throw new Error(r.errorMessage);
    expect(r.defects.map((d) => `${d.type} ${d.key?.customer_id}${d.column ? ` ${d.column}` : ''}`)).toEqual(order(byId(target, 1)));
  });
});
