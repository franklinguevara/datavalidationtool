import { describe, expect, it } from 'vitest';
import { compareResults } from './compare';
import type { CompareOptions, Defect, ResultSet } from './types';

const rs = (cols: string[], rows: unknown[][]): ResultSet => ({
  columns: cols.map((name) => ({ name })),
  rows,
});

const opts = (o: Partial<CompareOptions> = {}): CompareOptions => ({
  keyColumns: [],
  ignoreColumns: [],
  tolerance: '0',
  caseInsensitive: false,
  trim: false,
  maxDefects: 10_000,
  ...o,
});

const types = (d: Defect[]) => d.map((x) => x.type);

describe('compareResults — keyed', () => {
  const cols = ['id', 'name', 'amount'];
  const base = [
    [1, 'Ana', '10.00'],
    [2, 'Bob', '20.00'],
  ];

  it('passes when rows match regardless of row order', () => {
    const r = compareResults(rs(cols, base), rs(cols, [...base].reverse()), opts({ keyColumns: ['id'] }));
    expect(r).toMatchObject({
      status: 'PASS',
      defectCount: 0,
      sourceRowCount: 2,
      targetRowCount: 2,
      mode: 'keyed',
    });
    if (r.status !== 'ERROR') expect(r.defects).toEqual([]);
  });

  it('reports missing in target, missing in source and the row count', () => {
    const r = compareResults(
      rs(cols, base),
      rs(cols, [base[0], [3, 'Cid', '30']]),
      opts({ keyColumns: ['id'] }),
    );
    expect(r.status).toBe('FAIL');
    if (r.status === 'ERROR') return;
    expect(r.defectSummary).toEqual({ MISSING_IN_TARGET: 1, MISSING_IN_SOURCE: 1 });
    const missingT = r.defects.find((d) => d.type === 'MISSING_IN_TARGET')!;
    expect(missingT).toMatchObject({
      key: { id: '2' },
      column: null,
      count: 1,
      row: { id: '2', name: 'Bob', amount: '20' },
    });
    const missingS = r.defects.find((d) => d.type === 'MISSING_IN_SOURCE')!;
    expect(missingS).toMatchObject({ key: { id: '3' }, row: { id: '3', name: 'Cid', amount: '30' } });
  });

  it('keeps row counts as figures, not a ROW_COUNT_MISMATCH defect (test report 1650, F2)', () => {
    const r = compareResults(rs(cols, base), rs(cols, [base[0]]), opts({ keyColumns: ['id'] }));
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(r).toMatchObject({ sourceRowCount: 2, targetRowCount: 1, defectCount: 1 });
    expect(types(r.defects)).toEqual(['MISSING_IN_TARGET']);
  });

  it('reports one VALUE_MISMATCH per differing column per row', () => {
    const r = compareResults(
      rs(cols, base),
      rs(cols, [
        [1, 'ANA', '10.01'],
        [2, 'Bob', '20.00'],
      ]),
      opts({ keyColumns: ['id'] }),
    );
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(r.defects).toEqual([
      {
        type: 'VALUE_MISMATCH',
        key: { id: '1' },
        column: 'name',
        sourceValue: 'Ana',
        targetValue: 'ANA',
        count: 1,
        row: null,
      },
      {
        type: 'VALUE_MISMATCH',
        key: { id: '1' },
        column: 'amount',
        sourceValue: '10',
        targetValue: '10.01',
        count: 1,
        row: null,
      },
    ]);
  });

  it('applies tolerance, decimal scale and the case/trim flags', () => {
    const r = compareResults(
      rs(cols, [[1, ' Ana ', '10.50']]),
      rs(cols, [[1, 'ana', '10.509']]),
      opts({ keyColumns: ['id'], tolerance: '0.01', trim: true, caseInsensitive: true }),
    );
    expect(r.status).toBe('PASS');
  });

  it('treats NULL = NULL but NULL ≠ empty string', () => {
    const c = ['id', 'd'];
    const r = compareResults(
      rs(c, [
        [1, null],
        [2, null],
      ]),
      rs(c, [
        [1, null],
        [2, ''],
      ]),
      opts({ keyColumns: ['id'] }),
    );
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(r.defects).toEqual([
      {
        type: 'VALUE_MISMATCH',
        key: { id: '2' },
        column: 'd',
        sourceValue: null,
        targetValue: '',
        count: 1,
        row: null,
      },
    ]);
  });

  it('matches column names case-insensitively and in any order (Snowflake UPPERCASE vs Postgres)', () => {
    const r = compareResults(
      rs(['customer_id', 'email', 'updated_at'], [[1, 'a@x', '2025-01-01 00:00:00']]),
      rs(['EMAIL', 'UPDATED_AT', 'CUSTOMER_ID'], [['a@x', '2025-01-02T00:00:00.000', '1']]),
      opts({ keyColumns: ['Customer_ID'], ignoreColumns: ['UPDATED_AT'] }),
    );
    expect(r.status).toBe('PASS');
  });

  it('reports the source-side column name in defects', () => {
    const r = compareResults(
      rs(['ID', 'Email'], [[1, 'a']]),
      rs(['id', 'EMAIL'], [[1, 'b']]),
      opts({ keyColumns: ['id'] }),
    );
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(r.defects[0]).toMatchObject({ column: 'Email', key: { ID: '1' } });
  });

  it('matches keys across engines (number vs numeric string, timestamp formats)', () => {
    const c = ['k', 'ts', 'v'];
    const r = compareResults(
      rs(c, [[1, new Date('2025-06-03T23:59:59.999Z'), 5]]),
      rs(c, [['1.0', '2025-06-03 23:59:59.999123', '5.000']]),
      opts({ keyColumns: ['k', 'ts'] }),
    );
    expect(r.status).toBe('PASS');
  });

  describe('duplicate keys (test report 1650, F1)', () => {
    const dupOpts = opts({ keyColumns: ['id'] });
    const run = (s: unknown[][], t: unknown[][]) => {
      const r = compareResults(rs(cols, s), rs(cols, t), dupOpts);
      if (r.status === 'ERROR') throw new Error('unexpected');
      return r;
    };
    const twin = [1, 'Ana', '99.00'];

    it('target side: one DUPLICATE_KEY with both counts and no value comparison, in any row order', () => {
      const r = run(base, [base[0], twin, base[1]]);
      expect(r.defectSummary).toEqual({ DUPLICATE_KEY: 1 });
      expect(r.defects).toEqual([
        expect.objectContaining({ type: 'DUPLICATE_KEY', key: { id: '1' }, sourceValue: '1', targetValue: '2', count: 2 }),
      ]);
      expect(run(base, [twin, base[0], base[1]]).defects).toEqual(r.defects);
    });

    it('source side: same rule, mirrored', () => {
      const r = run([twin, base[0], base[1]], base);
      expect(r.defects).toEqual([
        expect.objectContaining({ type: 'DUPLICATE_KEY', key: { id: '1' }, sourceValue: '2', targetValue: '1', count: 2 }),
      ]);
      expect(run([base[0], twin, base[1]], base).defects).toEqual(r.defects);
    });

    it('both sides: one defect for the key, with each side\'s count', () => {
      const r = run([base[0], base[0], twin, base[1]], [twin, base[0], base[1]]);
      expect(r.defects).toEqual([
        expect.objectContaining({ type: 'DUPLICATE_KEY', key: { id: '1' }, sourceValue: '3', targetValue: '2', count: 3 }),
      ]);
    });

    it('a duplicated key absent on the other side is also missing there (count "0")', () => {
      const r = run(base, [...base, [3, 'Cid', '30'], [3, 'Cid', '31']]);
      expect(r.defects).toEqual([
        expect.objectContaining({ type: 'MISSING_IN_SOURCE', key: { id: '3' } }),
        expect.objectContaining({ type: 'DUPLICATE_KEY', key: { id: '3' }, sourceValue: '0', targetValue: '2', count: 2 }),
      ]);
    });

    it('other keys are still value-compared', () => {
      const r = run(base, [base[0], twin, [2, 'Bob', '21.00']]);
      expect(r.defectSummary).toEqual({ DUPLICATE_KEY: 1, VALUE_MISMATCH: 1 });
      expect(r.defects.find((d) => d.type === 'VALUE_MISMATCH')).toMatchObject({ key: { id: '2' }, column: 'amount' });
    });
  });

  it('errors when a key column is missing on either side', () => {
    const r = compareResults(rs(['id', 'a'], [[1, 1]]), rs(['a'], [[1]]), opts({ keyColumns: ['id'] }));
    expect(r).toMatchObject({ status: 'ERROR' });
    if (r.status === 'ERROR') expect(r.errorMessage).toMatch(/key column "id" is missing in the target/i);
    const r2 = compareResults(rs(['a'], [[1]]), rs(['id', 'a'], [[1, 1]]), opts({ keyColumns: ['id'] }));
    if (r2.status === 'ERROR') expect(r2.errorMessage).toMatch(/missing in the source/i);
    else throw new Error('expected ERROR');
  });

  it('errors on duplicate column names in one result', () => {
    const r = compareResults(rs(['a', 'A'], [[1, 1]]), rs(['a'], [[1]]), opts());
    expect(r.status).toBe('ERROR');
  });
});

describe('compareResults — schema', () => {
  it('reports SCHEMA_MISMATCH for columns only on one side and compares the rest', () => {
    const r = compareResults(
      rs(
        ['customer_id', 'phone'],
        [
          [1, '555'],
          [2, '556'],
        ],
      ),
      rs(
        ['customer_id', 'phone_number'],
        [
          [1, '555'],
          [2, '999'],
        ],
      ),
      opts({ keyColumns: ['customer_id'] }),
    );
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(r.defects).toEqual([
      {
        type: 'SCHEMA_MISMATCH',
        key: null,
        column: 'phone',
        sourceValue: 'phone',
        targetValue: null,
        count: 1,
        row: null,
      },
      {
        type: 'SCHEMA_MISMATCH',
        key: null,
        column: 'phone_number',
        sourceValue: null,
        targetValue: 'phone_number',
        count: 1,
        row: null,
      },
    ]);
  });

  it('does not report ignored columns as schema mismatches', () => {
    const r = compareResults(
      rs(['id', 'etl_batch_id'], [[1, 9]]),
      rs(['id'], [[1]]),
      opts({ keyColumns: ['id'], ignoreColumns: ['ETL_BATCH_ID'] }),
    );
    expect(r.status).toBe('PASS');
  });
});

describe('compareResults — keyless', () => {
  it('compares multi-row results as multisets with counts', () => {
    const c = ['status', 'n'];
    const r = compareResults(
      rs(c, [
        ['shipped', 7],
        ['shipped', 7],
        ['pending', 3],
        ['x', 1],
      ]),
      rs(c, [
        ['pending', '3.0'],
        ['shipped', 7],
        ['cancelled', 3],
        ['cancelled', 3],
        ['x', 1],
      ]),
      opts(),
    );
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(r.mode).toBe('keyless');
    expect(r.defects).toEqual([
      {
        type: 'ROW_COUNT_MISMATCH',
        key: null,
        column: null,
        sourceValue: '4',
        targetValue: '5',
        count: 1,
        row: null,
      },
      {
        type: 'MISSING_IN_TARGET',
        key: null,
        column: null,
        sourceValue: null,
        targetValue: null,
        count: 1,
        row: { status: 'shipped', n: '7' },
      },
      {
        type: 'MISSING_IN_SOURCE',
        key: null,
        column: null,
        sourceValue: null,
        targetValue: null,
        count: 2,
        row: { status: 'cancelled', n: '3' },
      },
    ]);
  });

  it('ignores column order and @ignore columns in keyless mode', () => {
    const r = compareResults(
      rs(
        ['a', 'b', 'load_ts'],
        [
          [1, 2, 'x'],
          [3, 4, 'y'],
        ],
      ),
      rs(
        ['B', 'A', 'LOAD_TS'],
        [
          [4, 3, 'z'],
          [2, 1, 'w'],
        ],
      ),
      opts({ ignoreColumns: ['load_ts'] }),
    );
    expect(r.status).toBe('PASS');
  });

  it('compares single-row aggregates column by column with tolerance', () => {
    const c = ['orders', 'revenue'];
    const pass = compareResults(
      rs(c, [[12, '1775.32']]),
      rs(c, [['12', '1775.325']]),
      opts({ tolerance: '0.01' }),
    );
    expect(pass).toMatchObject({ status: 'PASS', mode: 'single-row' });
    const fail = compareResults(
      rs(c, [[12, '1775.32']]),
      rs(c, [[11, '1741.995']]),
      opts({ tolerance: '0.01' }),
    );
    if (fail.status === 'ERROR') throw new Error('unexpected');
    expect(fail.defects).toEqual([
      {
        type: 'VALUE_MISMATCH',
        key: null,
        column: 'orders',
        sourceValue: '12',
        targetValue: '11',
        count: 1,
        row: null,
      },
      {
        type: 'VALUE_MISMATCH',
        key: null,
        column: 'revenue',
        sourceValue: '1775.32',
        targetValue: '1741.995',
        count: 1,
        row: null,
      },
    ]);
  });

  it('handles empty results on both sides', () => {
    expect(compareResults(rs(['a'], []), rs(['a'], []), opts())).toMatchObject({
      status: 'PASS',
      defectCount: 0,
    });
  });

  it('treats one empty side as missing rows', () => {
    const r = compareResults(rs(['total'], [[5]]), rs(['total'], []), opts());
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(types(r.defects)).toEqual(['ROW_COUNT_MISMATCH', 'MISSING_IN_TARGET']);
  });
});

describe('compareResults — defect cap and truncation', () => {
  it('stores at most maxDefects but counts all of them', () => {
    const c = ['id'];
    const r = compareResults(
      rs(
        c,
        Array.from({ length: 50 }, (_, i) => [i]),
      ),
      rs(c, []),
      opts({ keyColumns: ['id'], maxDefects: 10 }),
    );
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(r.defectCount).toBe(50);
    expect(r.defects).toHaveLength(10);
    expect(r.defectSummary).toEqual({ MISSING_IN_TARGET: 50 });
  });

  it('truncates long values to 1,000 characters', () => {
    const long = 'x'.repeat(5000);
    const r = compareResults(
      rs(['id', 'v'], [[1, long]]),
      rs(['id', 'v'], [[1, 'y']]),
      opts({ keyColumns: ['id'] }),
    );
    if (r.status === 'ERROR') throw new Error('unexpected');
    expect(r.defects[0].sourceValue).toHaveLength(1000);
  });
});

describe('compareResults — match statistics (MR §7.3)', () => {
  const cols = ['id', 'name', 'amount'];
  const src = [
    [1, 'Ana', '10.00'],
    [2, 'Bob', '20.00'],
    [3, 'Cid', '30.00'],
    [4, 'Dee', '40.00'],
    [5, 'Eve', '50.00'],
    [5, 'Eve', '50.00'],
  ];
  const tgt = [
    [1, 'Ana', '10'],
    [2, 'Bob', '21.00'],
    [3, 'Cyd', '31.00'],
    [5, 'Eve', '50.00'],
    [6, 'Fay', '60.00'],
  ];

  it('keyed: pairs compared (not missing, not duplicated), identical rows and per-column counts', () => {
    const r = compareResults(rs(cols, src), rs(cols, tgt), opts({ keyColumns: ['id'] }));
    if (r.status === 'ERROR') throw new Error(r.errorMessage);
    expect(r.stats).toEqual({
      rowsCompared: 3, // ids 1, 2, 3 (4 and 6 are missing, 5 is duplicated)
      rowsIdentical: 1,
      rowsDifferent: 5, // 2, 3 (values), 4, 6 (missing), 5 (duplicated)
      columns: [
        { column: 'name', compared: 3, identical: 2 },
        { column: 'amount', compared: 3, identical: 1 },
      ],
    });
  });

  it('keyed: keeps the keys of identical rows up to the limit, then says so', () => {
    const rows = Array.from({ length: 5 }, (_, i) => [i, 'x', '1']);
    const kept = compareResults(rs(cols, rows), rs(cols, rows), opts({ keyColumns: ['id'], matchedKeysLimit: 10 }));
    if (kept.status === 'ERROR') throw new Error(kept.errorMessage);
    expect(kept.stats).toMatchObject({ rowsIdentical: 5, matchedKeys: { keys: [{ id: '0' }, { id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }], truncated: false } });
    const capped = compareResults(rs(cols, rows), rs(cols, rows), opts({ keyColumns: ['id'], matchedKeysLimit: 3 }));
    if (capped.status === 'ERROR') throw new Error(capped.errorMessage);
    expect(capped.stats.matchedKeys).toEqual({ keys: [{ id: '0' }, { id: '1' }, { id: '2' }], truncated: true });
    // Off by default.
    const off = compareResults(rs(cols, rows), rs(cols, rows), opts({ keyColumns: ['id'] }));
    if (off.status === 'ERROR') throw new Error(off.errorMessage);
    expect(off.stats.matchedKeys).toBeUndefined();
  });

  it('single-row: one row compared, columns compared once', () => {
    const r = compareResults(rs(['n', 'total'], [[3, '9.50']]), rs(['n', 'total'], [[3, '9.75']]), opts());
    if (r.status === 'ERROR') throw new Error(r.errorMessage);
    expect(r.stats).toEqual({
      rowsCompared: 1,
      rowsIdentical: 0,
      rowsDifferent: 1,
      columns: [
        { column: 'n', compared: 1, identical: 1 },
        { column: 'total', compared: 1, identical: 0 },
      ],
    });
  });

  it('keyless: rows compared = the larger side, identical = rows found on both sides; no per-column counts', () => {
    const r = compareResults(rs(['a'], [[1], [1], [2], [3]]), rs(['a'], [[1], [2], [2]]), opts());
    if (r.status === 'ERROR') throw new Error(r.errorMessage);
    expect(r.stats).toEqual({ rowsCompared: 4, rowsIdentical: 2, rowsDifferent: 3, columns: [] }); // 1 and 3 extra in source, 2 extra in target
  });
});
