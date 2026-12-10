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
    }
  | {
      status: 'ERROR';
      errorMessage: string;
      sourceRowCount: number;
      targetRowCount: number;
    };
