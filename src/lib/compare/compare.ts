import { Decimal, normalizeValue, valuesEqual, type NormalizeFlags, type NormalizedValue } from './normalize';
import type {
  CompareMode,
  CompareOptions,
  CompareOutcome,
  Defect,
  DefectSummary,
  MatchStats,
  DefectType,
  ResultSet,
} from './types';
import { DEFECT_TYPES } from './types';

const MAX_VALUE_LENGTH = 1000;

const truncate = (s: string | null): string | null =>
  s !== null && s.length > MAX_VALUE_LENGTH ? s.slice(0, MAX_VALUE_LENGTH) : s;

class DefectSink {
  readonly defects: Defect[] = [];
  readonly summary: DefectSummary = {};
  total = 0;
  constructor(private readonly max: number) {}

  add(type: DefectType, d: Partial<Omit<Defect, 'type'>> = {}): void {
    this.total++;
    this.summary[type] = (this.summary[type] ?? 0) + 1;
    if (this.defects.length >= this.max) return;
    this.defects.push({
      type,
      key: d.key ?? null,
      column: d.column ?? null,
      sourceValue: truncate(d.sourceValue ?? null),
      targetValue: truncate(d.targetValue ?? null),
      count: d.count ?? 1,
      row: d.row ?? null,
    });
  }
}

const TYPE_ORDER = Object.fromEntries(DEFECT_TYPES.map((type, i) => [type, i])) as Record<DefectType, number>;

const NUMERIC = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

/** NULL first; two numbers by value (decimal, never float); otherwise by code unit, locale-independent. */
function compareValues(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (NUMERIC.test(a) && NUMERIC.test(b)) return new Decimal(a).comparedTo(new Decimal(b));
  return a < b ? -1 : 1;
}

/** Keyed defects by their key values in key-column order; keyless ones keep the order found. */
function compareKeys(a: Record<string, string | null> | null, b: Record<string, string | null> | null): number {
  if (!a || !b) return a ? 1 : b ? -1 : 0;
  const av = Object.values(a);
  const bv = Object.values(b);
  for (let i = 0; i < Math.min(av.length, bv.length); i++) {
    const c = compareValues(av[i], bv[i]);
    if (c) return c;
  }
  return av.length - bv.length;
}

/** Columns in source query order; names not in the source result after them, by name. */
function compareColumns(a: string | null, b: string | null, rank: Map<string, number>): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  const ra = rank.get(a) ?? Number.MAX_SAFE_INTEGER;
  const rb = rank.get(b) ?? Number.MAX_SAFE_INTEGER;
  return ra - rb || (a < b ? -1 : 1);
}

interface Side {
  label: 'source' | 'target';
  names: string[];
  /** lower-cased name → column index */
  index: Map<string, number>;
  rows: unknown[][];
}

function buildSide(label: Side['label'], rs: ResultSet): Side | string {
  const index = new Map<string, number>();
  const names = rs.columns.map((c) => c.name);
  for (let i = 0; i < names.length; i++) {
    const lower = names[i].toLowerCase();
    if (index.has(lower))
      return `Duplicate column name "${names[i]}" in the ${label} result; alias it in the SQL`;
    index.set(lower, i);
  }
  return { label, names, index, rows: rs.rows };
}

/**
 * Compares two query results (SPEC §8.2). Pure and synchronous: no I/O.
 * Column names, @key and @ignore are matched case-insensitively.
 */
export function compareResults(source: ResultSet, target: ResultSet, o: CompareOptions): CompareOutcome {
  const sourceRowCount = source.rows.length;
  const targetRowCount = target.rows.length;
  const error = (errorMessage: string): CompareOutcome => ({
    status: 'ERROR',
    errorMessage,
    sourceRowCount,
    targetRowCount,
  });

  const s = buildSide('source', source);
  if (typeof s === 'string') return error(s);
  const t = buildSide('target', target);
  if (typeof t === 'string') return error(t);

  const flags: NormalizeFlags = { trim: o.trim, caseInsensitive: o.caseInsensitive };
  const tolerance = new Decimal(o.tolerance || '0');
  const ignore = new Set(o.ignoreColumns.map((c) => c.toLowerCase()));
  const keys = [...new Set(o.keyColumns.map((c) => c.toLowerCase()))];

  for (const k of keys) {
    for (const side of [s, t]) {
      if (!side.index.has(k)) return error(`Key column "${k}" is missing in the ${side.label} result`);
    }
  }

  const sink = new DefectSink(o.maxDefects);

  // Step 1 — column alignment.
  for (const [lower, i] of s.index) {
    if (!t.index.has(lower) && !ignore.has(lower)) {
      sink.add('SCHEMA_MISMATCH', { column: s.names[i], sourceValue: s.names[i] });
    }
  }
  for (const [lower, i] of t.index) {
    if (!s.index.has(lower) && !ignore.has(lower)) {
      sink.add('SCHEMA_MISMATCH', { column: t.names[i], targetValue: t.names[i] });
    }
  }

  // Step 4 (recorded up-front so it survives the defect cap). Keyed checks report the two row counts
  // as figures only: their difference is the net of the MISSING_* and DUPLICATE_KEY defects, so a
  // defect for it would count the same rows twice (test report 1650, F2; decisions D-096).
  if (keys.length === 0 && sourceRowCount !== targetRowCount) {
    sink.add('ROW_COUNT_MISMATCH', {
      sourceValue: String(sourceRowCount),
      targetValue: String(targetRowCount),
    });
  }

  const keySet = new Set(keys);
  /** Shared, non-ignored columns in source order: [lower, sourceIdx, targetIdx]. */
  const shared: [string, number, number][] = [];
  for (const [lower, i] of s.index) {
    const j = t.index.get(lower);
    if (j !== undefined && !ignore.has(lower)) shared.push([lower, i, j]);
  }

  const norm = (v: unknown) => normalizeValue(v, flags);
  const rowRecord = (side: Side, row: unknown[]): Record<string, string | null> => {
    const r: Record<string, string | null> = {};
    side.names.forEach((n, i) => (r[n] = truncate(norm(row[i]).text)));
    return r;
  };

  let mode: CompareMode;
  const stats: MatchStats = { rowsCompared: 0, rowsIdentical: 0, rowsDifferent: 0, columns: [] };

  if (keys.length > 0) {
    mode = 'keyed';
    const valueCols = shared.filter(([lower]) => !keySet.has(lower));
    const sKeyIdx = keys.map((k) => s.index.get(k)!);
    const tKeyIdx = keys.map((k) => t.index.get(k)!);
    const keyNames = sKeyIdx.map((i) => s.names[i]);

    type Entry = { row: unknown[]; count: number; key: NormalizedValue[] };
    const index = (rows: unknown[][], idx: number[]) => {
      const m = new Map<string, Entry>();
      for (const row of rows) {
        const key = idx.map((i) => norm(row[i]));
        const ks = JSON.stringify(key.map((k) => k.cmp));
        const e = m.get(ks);
        if (e) e.count++;
        else m.set(ks, { row, count: 1, key });
      }
      return m;
    };
    const keyRecord = (key: NormalizedValue[]) => {
      const r: Record<string, string | null> = {};
      keyNames.forEach((n, i) => (r[n] = truncate(key[i].text)));
      return r;
    };

    const sMap = index(s.rows, sKeyIdx);
    const tMap = index(t.rows, tKeyIdx);
    const colStats = valueCols.map(([, si]) => ({ column: s.names[si], compared: 0, identical: 0 }));
    stats.columns = colStats;
    const keepKeys = o.matchedKeysLimit ?? 0;
    if (keepKeys > 0) stats.matchedKeys = { keys: [], truncated: false };

    // One DUPLICATE_KEY per key duplicated on either side, with both sides' counts. Which of the rows
    // would be value-compared depends on row order, so a duplicated key is excluded from value
    // comparison (test report 1650, F1; decisions D-096).
    const duplicated = new Set<string>();
    const duplicate = (ks: string, e: Entry) => {
      const sCount = sMap.get(ks)?.count ?? 0;
      const tCount = tMap.get(ks)?.count ?? 0;
      if (duplicated.has(ks) || (sCount < 2 && tCount < 2)) return;
      duplicated.add(ks);
      sink.add('DUPLICATE_KEY', {
        key: keyRecord(e.key),
        sourceValue: String(sCount),
        targetValue: String(tCount),
        count: Math.max(sCount, tCount),
      });
    };
    for (const [ks, e] of sMap) duplicate(ks, e);
    for (const [ks, e] of tMap) duplicate(ks, e);

    for (const [ks, se] of sMap) {
      const te = tMap.get(ks);
      if (!te) {
        sink.add('MISSING_IN_TARGET', { key: keyRecord(se.key), row: rowRecord(s, se.row) });
        continue;
      }
      if (duplicated.has(ks)) continue;
      stats.rowsCompared++;
      let identical = true;
      valueCols.forEach(([, si, ti], c) => {
        const a = norm(se.row[si]);
        const b = norm(te.row[ti]);
        colStats[c].compared++;
        if (valuesEqual(a, b, tolerance)) {
          colStats[c].identical++;
          return;
        }
        identical = false;
        sink.add('VALUE_MISMATCH', {
          key: keyRecord(se.key),
          column: s.names[si],
          sourceValue: a.text,
          targetValue: b.text,
        });
      });
      if (identical) {
        stats.rowsIdentical++;
        const mk = stats.matchedKeys;
        if (mk) {
          if (mk.keys.length < keepKeys) mk.keys.push(keyRecord(se.key));
          else mk.truncated = true;
        }
      }
    }
    let onlyInTarget = 0;
    for (const [ks, te] of tMap) {
      if (sMap.has(ks)) continue;
      onlyInTarget++;
      sink.add('MISSING_IN_SOURCE', { key: keyRecord(te.key), row: rowRecord(t, te.row) });
    }
    stats.rowsDifferent = sMap.size + onlyInTarget - stats.rowsIdentical;
  } else if (sourceRowCount === 1 && targetRowCount === 1) {
    // Single-row aggregate: column by column, tolerance applies.
    mode = 'single-row';
    stats.rowsCompared = 1;
    let identical = true;
    for (const [, si, ti] of shared) {
      const a = norm(s.rows[0][si]);
      const b = norm(t.rows[0][ti]);
      const equal = valuesEqual(a, b, tolerance);
      stats.columns.push({ column: s.names[si], compared: 1, identical: equal ? 1 : 0 });
      if (!equal) {
        identical = false;
        sink.add('VALUE_MISMATCH', { column: s.names[si], sourceValue: a.text, targetValue: b.text });
      }
    }
    if (identical) stats.rowsIdentical = 1;
    else stats.rowsDifferent = 1;
  } else {
    // Keyless multiset: hash of normalized values in sorted-column order.
    mode = 'keyless';
    const sorted = [...shared].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
    type Entry = { row: unknown[]; count: number };
    const count = (rows: unknown[][], pick: (c: [string, number, number]) => number) => {
      const m = new Map<string, Entry>();
      for (const row of rows) {
        const h = JSON.stringify(sorted.map((c) => norm(row[pick(c)]).cmp));
        const e = m.get(h);
        if (e) e.count++;
        else m.set(h, { row, count: 1 });
      }
      return m;
    };
    const sMap = count(s.rows, (c) => c[1]);
    const tMap = count(t.rows, (c) => c[2]);
    stats.rowsCompared = Math.max(sourceRowCount, targetRowCount);
    for (const [h, se] of sMap) stats.rowsIdentical += Math.min(se.count, tMap.get(h)?.count ?? 0);
    for (const [h, se] of sMap) {
      const surplus = se.count - (tMap.get(h)?.count ?? 0);
      if (surplus > 0) {
        stats.rowsDifferent += surplus;
        sink.add('MISSING_IN_TARGET', { count: surplus, row: rowRecord(s, se.row) });
      }
    }
    for (const [h, te] of tMap) {
      const surplus = te.count - (sMap.get(h)?.count ?? 0);
      if (surplus > 0) {
        stats.rowsDifferent += surplus;
        sink.add('MISSING_IN_SOURCE', { count: surplus, row: rowRecord(t, te.row) });
      }
    }
  }

  // Stable, readable order (test report 1650, F12; D-101): the defects kept under the cap are the
  // first found, then sorted by type, key and column so screens and exports don't depend on row order.
  const columnRank = new Map(s.names.map((n, i) => [n, i] as const));
  sink.defects.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || compareKeys(a.key, b.key) || compareColumns(a.column, b.column, columnRank));

  return {
    status: sink.total === 0 ? 'PASS' : 'FAIL',
    mode,
    sourceRowCount,
    targetRowCount,
    defectCount: sink.total,
    defects: sink.defects,
    defectSummary: sink.summary,
    stats,
  };
}
