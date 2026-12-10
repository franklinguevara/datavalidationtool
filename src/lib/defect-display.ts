/**
 * How a stored defect reads on screen, in print and in exports (test report 1650, F3, F4, F8).
 * Pure, no I/O, safe on the client. The NULL badge is only for SQL NULL in compared data: every
 * other empty side is an absence ("(no row)", "(no column)") or a count.
 */
import { t } from '@/i18n/en';
import { classifyText, numericDelta, type TextDifference } from './diff-display';

type Side = 'source' | 'target';

export interface DefectLike {
  type: string;
  key: unknown;
  sourceValue: string | null;
  targetValue: string | null;
}

export type SideCell =
  /** VALUE_MISMATCH: compared data; `null` is SQL NULL. */
  | { kind: 'value'; value: string | null }
  /** ROW_COUNT_MISMATCH / DUPLICATE_KEY: rows on that side. */
  | { kind: 'count'; value: string }
  /** SCHEMA_MISMATCH: the column exists on that side. */
  | { kind: 'column'; name: string }
  /** MISSING_*: the row exists on that side (its values are in `row`). */
  | { kind: 'row' }
  | { kind: 'noRow' }
  | { kind: 'noColumn' }
  /** Older stored defects that recorded only one side (e.g. DUPLICATE_KEY before D-096). */
  | { kind: 'unknown' };

export type SideKind = SideCell['kind'];

export function sideCell(d: DefectLike, side: Side): SideCell {
  const v = side === 'source' ? d.sourceValue : d.targetValue;
  switch (d.type) {
    case 'VALUE_MISMATCH':
      return { kind: 'value', value: v };
    case 'ROW_COUNT_MISMATCH':
    case 'DUPLICATE_KEY':
      return v === null ? { kind: 'unknown' } : { kind: 'count', value: v };
    case 'SCHEMA_MISMATCH':
      return v === null ? { kind: 'noColumn' } : { kind: 'column', name: v };
    case 'MISSING_IN_TARGET':
      return side === 'source' ? { kind: 'row' } : { kind: 'noRow' };
    case 'MISSING_IN_SOURCE':
      return side === 'target' ? { kind: 'row' } : { kind: 'noRow' };
    default:
      return { kind: 'value', value: v };
  }
}

export type Difference =
  | { kind: 'numeric'; delta: string; percent: string | null; plain: string }
  | { kind: 'text'; codes: TextDifference[] };

/** The Difference column: a numeric delta for numbers, a text classification for other mismatches. */
export function differenceOf(d: DefectLike): Difference | null {
  if (d.type !== 'VALUE_MISMATCH' && d.type !== 'ROW_COUNT_MISMATCH') return null;
  const n = numericDelta(d.sourceValue, d.targetValue);
  if (n) return { kind: 'numeric', ...n };
  if (d.type !== 'VALUE_MISMATCH') return null;
  const codes = classifyText(d.sourceValue, d.targetValue);
  return codes ? { kind: 'text', codes } : null;
}

/** "Whitespace only", "Case and accents only", "NULL vs value", "+0.50 (0.4%)"… */
export function differenceText(diff: Difference | null): string | null {
  if (!diff) return null;
  if (diff.kind === 'numeric') return diff.percent ? `${diff.delta} (${diff.percent})` : diff.delta;
  const L = t.defects.differences;
  const only = diff.codes.filter((c) => c === 'whitespace' || c === 'case' || c === 'accents');
  return only.length ? L.only(only.map((c) => L[c])) : L[diff.codes[0]];
}

/**
 * The Difference value in exports: the plain signed delta for numbers ("+5", "-33.33": sortable,
 * and not mistaken for a spreadsheet formula), the label for text.
 */
export function differenceExport(diff: Difference | null): string | null {
  if (!diff) return null;
  return diff.kind === 'numeric' ? diff.plain : differenceText(diff);
}

/** The key columns of a check's defects (every keyed defect of one check has the same ones). */
export function keyColumnsOf(defects: readonly { key: unknown }[]): string[] {
  for (const d of defects) {
    if (d.key && typeof d.key === 'object') return Object.keys(d.key as Record<string, unknown>);
  }
  return [];
}

/** Key values for the Key column: one key prints just its value, a composite key `a=1, b=2`. */
export function keyParts(key: unknown): { name: string; value: string | null }[] | null {
  if (!key || typeof key !== 'object') return null;
  return Object.entries(key as Record<string, unknown>).map(([name, v]) => ({ name, value: v === null || v === undefined ? null : String(v) }));
}

/** Result column names per side, in query order (empty for runs before D-098). */
export interface ResultColumns {
  source: readonly string[];
  target: readonly string[];
}

/**
 * The stored row of a MISSING_* defect in query order (D-098): the stored JSON is jsonb, which
 * reorders keys. Columns of the side that has the row come first; anything else keeps its stored place.
 */
export function orderedRow(d: { type: string; row?: unknown }, columns: ResultColumns): [string, string | null][] | null {
  if (!d.row || typeof d.row !== 'object') return null;
  const row = d.row as Record<string, unknown>;
  const order = d.type === 'MISSING_IN_SOURCE' ? columns.target : columns.source;
  const names = [...order.filter((c) => c in row), ...Object.keys(row).filter((k) => !order.includes(k))];
  return names.map((k) => [k, row[k] === null || row[k] === undefined ? null : String(row[k])]);
}

const PREVIEW_COLUMNS = 3;
const PREVIEW_CHARS = 40;

/** "Uma, Patel, uma.patel@example.com": the first non-key values of a row (test report 1650, F6). */
export function rowPreview(entries: [string, string | null][] | null, keyColumns: readonly string[]): string | null {
  if (!entries) return null;
  const keys = new Set(keyColumns.map((k) => k.toLowerCase()));
  const shown = entries.filter(([k]) => !keys.has(k.toLowerCase())).slice(0, PREVIEW_COLUMNS);
  if (!shown.length) return null;
  return shown
    .map(([, v]) => {
      if (v === null) return t.defects.nullValue;
      if (v === '') return t.defects.emptyValue;
      const chars = Array.from(v);
      return chars.length > PREVIEW_CHARS ? `${chars.slice(0, PREVIEW_CHARS - 1).join('')}…` : v;
    })
    .join(', ');
}

/** "a=1, b=NULL" for a row in query order (keyless defects show their row in the Key column). */
export function rowText(entries: [string, string | null][] | null): string | null {
  return entries?.length ? entries.map(([k, v]) => `${k}=${v === null ? t.defects.nullValue : v}`).join(', ') : null;
}
