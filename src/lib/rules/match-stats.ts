/**
 * Match statistics per tier (SPEC_MONITORS_AND_RULES §7.3, D-123). Pure.
 *
 * The comparison counts rows and values (`MatchStats`); classification says which tier each difference
 * has. A row's tier is the worst tier among its differences (§5); identical rows are Match. Columns count
 * VALUE_MISMATCH differences by tier. Structural differences (SCHEMA_MISMATCH, ROW_COUNT_MISMATCH) are no row.
 */
import type { DefectType, MatchStats } from '../compare/types';
import { canonicalJson } from '../compare/normalize';
import { tierRank, type RuleTier } from './tiers';

export interface RowsByTier {
  match: number;
  expected: number;
  review: number;
  extreme: number;
}

export interface ColumnTierStats {
  column: string;
  compared: number;
  identical: number;
  expected: number;
  review: number;
  extreme: number;
}

/** Stored in `CheckResult.columnStats`. */
export interface StoredMatchStats {
  rowsByTier: RowsByTier;
  columns: ColumnTierStats[];
  /** With keepMatchedKeys: how many keys were kept and whether there were more (§7.3 "counts only with a note"). */
  matchedKeys?: { kept: number; truncated: boolean };
}

export interface ClassifiedDifference {
  type: DefectType | string;
  key: Record<string, string | null> | null;
  column: string | null;
  count: number;
  tier: RuleTier;
}

const KEY = { EXPECTED: 'expected', REVIEW: 'review', EXTREME: 'extreme' } as const;
const worse = (a: RuleTier | undefined, b: RuleTier): RuleTier => (a && tierRank(a) >= tierRank(b) ? a : b);

/**
 * `differences` must be every difference of the check, classified; null when they were not all kept
 * (no rule set: every difference is Review by A2, so the comparison's exact counts are enough).
 */
export function tierMatchStats(stats: MatchStats, differences: readonly ClassifiedDifference[] | null): StoredMatchStats {
  const rowsByTier: RowsByTier = { match: stats.rowsIdentical, expected: 0, review: 0, extreme: 0 };
  const columns: ColumnTierStats[] = stats.columns.map((c) => ({ ...c, expected: 0, review: 0, extreme: 0 }));
  const matchedKeys = stats.matchedKeys ? { kept: stats.matchedKeys.keys.length, truncated: stats.matchedKeys.truncated } : undefined;

  if (differences === null) {
    rowsByTier.review = stats.rowsDifferent;
    for (const c of columns) c.review = c.compared - c.identical;
    return { rowsByTier, columns, ...(matchedKeys ? { matchedKeys } : {}) };
  }

  const byColumn = new Map(columns.map((c) => [c.column, c]));
  const keyed = new Map<string, RuleTier>();
  let singleRow: RuleTier | undefined;
  for (const d of differences) {
    if (d.type === 'SCHEMA_MISMATCH' || d.type === 'ROW_COUNT_MISMATCH') continue;
    if (d.type === 'VALUE_MISMATCH' && d.column) {
      const c = byColumn.get(d.column);
      if (c) c[KEY[d.tier]]++;
    }
    if (d.key) {
      const k = canonicalJson(d.key);
      keyed.set(k, worse(keyed.get(k), d.tier));
    } else if (d.type === 'VALUE_MISMATCH') {
      singleRow = worse(singleRow, d.tier); // single-row checks: one row
    } else {
      rowsByTier[KEY[d.tier]] += d.count; // keyless surplus rows
    }
  }
  for (const t of keyed.values()) rowsByTier[KEY[t]]++;
  if (singleRow) rowsByTier[KEY[singleRow]]++;
  return { rowsByTier, columns, ...(matchedKeys ? { matchedKeys } : {}) };
}
