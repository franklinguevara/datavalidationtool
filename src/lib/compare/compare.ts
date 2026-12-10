import { Decimal, normalizeValue, valuesEqual, type NormalizeFlags, type NormalizedValue } from './normalize';
import type {
  CompareMode,
  CompareOptions,
  CompareOutcome,
  Defect,
  DefectSummary,
  DefectType,
  ResultSet,
} from './types';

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
      for (const [, si, ti] of valueCols) {
        const a = norm(se.row[si]);
        const b = norm(te.row[ti]);
        if (!valuesEqual(a, b, tolerance)) {
          sink.add('VALUE_MISMATCH', {
            key: keyRecord(se.key),
            column: s.names[si],
            sourceValue: a.text,
            targetValue: b.text,
          });
        }
      }
    }
    for (const [ks, te] of tMap) {
      if (!sMap.has(ks)) sink.add('MISSING_IN_SOURCE', { key: keyRecord(te.key), row: rowRecord(t, te.row) });
    }
  } else if (sourceRowCount === 1 && targetRowCount === 1) {
    // Single-row aggregate: column by column, tolerance applies.
    mode = 'single-row';
    for (const [, si, ti] of shared) {
      const a = norm(s.rows[0][si]);
      const b = norm(t.rows[0][ti]);
      if (!valuesEqual(a, b, tolerance)) {
        sink.add('VALUE_MISMATCH', { column: s.names[si], sourceValue: a.text, targetValue: b.text });
      }
    }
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
    for (const [h, se] of sMap) {
      const surplus = se.count - (tMap.get(h)?.count ?? 0);
      if (surplus > 0) sink.add('MISSING_IN_TARGET', { count: surplus, row: rowRecord(s, se.row) });
    }
    for (const [h, te] of tMap) {
      const surplus = te.count - (sMap.get(h)?.count ?? 0);
      if (surplus > 0) sink.add('MISSING_IN_SOURCE', { count: surplus, row: rowRecord(t, te.row) });
    }
  }

  return {
    status: sink.total === 0 ? 'PASS' : 'FAIL',
    mode,
    sourceRowCount,
    targetRowCount,
    defectCount: sink.total,
    defects: sink.defects,
    defectSummary: sink.summary,
  };
}
