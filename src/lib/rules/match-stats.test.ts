import { describe, expect, it } from 'vitest';
import { compareResults } from '../compare/compare';
import type { CompareOptions, ResultSet } from '../compare/types';
import { tierMatchStats, type ClassifiedDifference } from './match-stats';

const rs = (cols: string[], rows: unknown[][]): ResultSet => ({ columns: cols.map((name) => ({ name })), rows });
const opts = (o: Partial<CompareOptions> = {}): CompareOptions => ({ keyColumns: [], ignoreColumns: [], tolerance: '0', caseInsensitive: false, trim: false, maxDefects: 1e9, ...o });

const cols = ['id', 'name', 'amount'];
const src = [
  [1, 'Ana', '10.00'],
  [2, 'Bob', '20.00'],
  [3, 'Cid', '30.00'],
  [4, 'Dee', '40.00'],
];
const tgt = [
  [1, 'Ana', '10'],
  [2, 'Bob', '21.00'],
  [3, 'Cyd', '31.00'],
  [5, 'Fay', '60.00'],
];

function keyed() {
  const r = compareResults(rs(cols, src), rs(cols, tgt), opts({ keyColumns: ['id'] }));
  if (r.status === 'ERROR') throw new Error(r.errorMessage);
  return r;
}

describe('tierMatchStats (MR §7.3)', () => {
  it('without a rule set every differing row and value is Review, from the exact counts', () => {
    const r = keyed();
    expect(tierMatchStats(r.stats, null)).toEqual({
      rowsByTier: { match: 1, expected: 0, review: 4, extreme: 0 },
      columns: [
        { column: 'name', compared: 3, identical: 2, expected: 0, review: 1, extreme: 0 },
        { column: 'amount', compared: 3, identical: 1, expected: 0, review: 2, extreme: 0 },
      ],
    });
  });

  it('a row takes the worst tier of its differences; columns count values by tier', () => {
    const r = keyed();
    const tierOf = (d: (typeof r.defects)[number]): ClassifiedDifference['tier'] =>
      d.type === 'MISSING_IN_SOURCE' ? 'EXTREME' : d.column === 'amount' && d.key?.id === '2' ? 'EXPECTED' : 'REVIEW';
    const classified = r.defects.map((d) => ({ ...d, tier: tierOf(d) }));
    expect(tierMatchStats(r.stats, classified)).toEqual({
      rowsByTier: { match: 1, expected: 1, review: 2, extreme: 1 }, // 2: Expected; 3 (name+amount) and 4 (missing): Review; 5: Extreme
      columns: [
        { column: 'name', compared: 3, identical: 2, expected: 0, review: 1, extreme: 0 },
        { column: 'amount', compared: 3, identical: 1, expected: 1, review: 1, extreme: 0 },
      ],
    });
  });

  it('keyless surplus rows count by their tier; structural differences are no row', () => {
    const r = compareResults(rs(['a'], [[1], [1], [2]]), rs(['a', 'b'], [[1, 0], [3, 0]]), opts({ ignoreColumns: [] }));
    if (r.status === 'ERROR') throw new Error(r.errorMessage);
    const classified = r.defects.map((d) => ({ ...d, tier: d.type === 'MISSING_IN_TARGET' ? ('EXTREME' as const) : ('REVIEW' as const) }));
    const out = tierMatchStats(r.stats, classified);
    expect(out.rowsByTier.match).toBe(r.stats.rowsIdentical);
    expect(out.rowsByTier.extreme + out.rowsByTier.review + out.rowsByTier.expected).toBe(r.stats.rowsDifferent);
  });

  it('single-row checks are one row; kept matched keys are counted', () => {
    const r = compareResults(rs(['n', 't'], [[1, 2]]), rs(['n', 't'], [[1, 3]]), opts({ keyColumns: [] }));
    if (r.status === 'ERROR') throw new Error(r.errorMessage);
    expect(tierMatchStats(r.stats, r.defects.map((d) => ({ ...d, tier: 'EXPECTED' as const }))).rowsByTier).toEqual({ match: 0, expected: 1, review: 0, extreme: 0 });
    const k = compareResults(rs(cols, src), rs(cols, tgt), opts({ keyColumns: ['id'], matchedKeysLimit: 10 }));
    if (k.status === 'ERROR') throw new Error(k.errorMessage);
    expect(tierMatchStats(k.stats, null).matchedKeys).toEqual({ kept: 1, truncated: false });
  });
});
