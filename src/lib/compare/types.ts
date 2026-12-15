/** In display order: defects are sorted by it (D-101), and screens list types in it. */
export const DEFECT_TYPES = [
  'SCHEMA_MISMATCH',
  'ROW_COUNT_MISMATCH',
  'MISSING_IN_TARGET',
  'MISSING_IN_SOURCE',
  'DUPLICATE_KEY',
  'VALUE_MISMATCH',
] as const;

export type DefectType = (typeof DEFECT_TYPES)[number];

/** SPEC §8.3. Values are normalized and truncated to 1,000 characters; `null` is SQL NULL. */
export interface Defect {
  type: DefectType;
  /** Key column values (keyed mode), keyed by the source-side column name. */
  key: Record<string, string | null> | null;
  /** VALUE_MISMATCH / SCHEMA_MISMATCH: the column (source-side name when it exists there). */
  column: string | null;
  /**
   * VALUE_MISMATCH: the two values. SCHEMA_MISMATCH: the column name on the side that has it.
   * ROW_COUNT_MISMATCH (keyless and single-row checks only): the row counts.
   * DUPLICATE_KEY: rows with that key on each side ("0" when the key is absent there).
   */
  sourceValue: string | null;
  targetValue: string | null;
  /** Keyless surplus rows / DUPLICATE_KEY: the larger side's row count; default 1. */
  count: number;
  /** Full row (that side's column names) for MISSING_* defects. */
  row: Record<string, string | null> | null;
}

export interface ResultSet {
  columns: { name: string; type?: string }[];
  rows: unknown[][];
}

export interface CompareOptions {
  keyColumns: string[];
  ignoreColumns: string[];
  /** Absolute numeric tolerance as a decimal string. */
  tolerance: string;
  caseInsensitive: boolean;
  trim: boolean;
  /** DVT_MAX_DEFECTS_STORED_PER_CHECK: defects returned; all are still counted. */
  maxDefects: number;
  /** Keyed checks: keep the keys of identical rows, at most this many (MR §7.3 `keepMatchedKeys`). 0/absent = off. */
  matchedKeysLimit?: number;
}

/**
 * Match statistics (MR §7.3). Keyed: a row is compared when its key is on both sides exactly once; it is
 * identical when every shared value column is equal. Single-row: one row. Keyless: the larger side's row
 * count, identical = rows found on both sides; no per-column counts (rows are not paired).
 */
export interface MatchStats {
  rowsCompared: number;
  rowsIdentical: number;
  /**
   * Rows with at least one difference, exact before the defect cap. Keyed: distinct keys on either side
   * that are not identical (missing, duplicated or with a value difference). Keyless: surplus rows on
   * both sides. Single-row: 1 when any value differs.
   */
  rowsDifferent: number;
  /** Shared, non-key, non-ignored columns in source order. */
  columns: { column: string; compared: number; identical: number }[];
  matchedKeys?: { keys: Record<string, string | null>[]; truncated: boolean };
}

export type CompareMode = 'keyed' | 'keyless' | 'single-row';

export type DefectSummary = Partial<Record<DefectType, number>>;

export type CompareOutcome =
  | {
      status: 'PASS' | 'FAIL';
      mode: CompareMode;
      sourceRowCount: number;
      targetRowCount: number;
      /** True total. */
      defectCount: number;
      /** First `maxDefects` defects. */
      defects: Defect[];
      defectSummary: DefectSummary;
      stats: MatchStats;
    }
  | {
      status: 'ERROR';
      errorMessage: string;
      sourceRowCount: number;
      targetRowCount: number;
    };
