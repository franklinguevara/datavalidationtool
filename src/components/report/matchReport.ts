/**
 * Match report figures (SPEC_MONITORS_AND_RULES §7.3). Pure: percentages for display, rounded down so
 * "100%" only shows when everything matched.
 */
export interface MatchRows {
  match: number;
  expected: number;
  review: number;
  extreme: number;
}

/** "99.9%"; floor to one decimal, so 99.96% never reads as 100%. Null without a total. */
export function percent(part: number, total: number | null | undefined): string | null {
  if (!total || total <= 0) return null;
  const p = Math.floor((part / total) * 1000) / 10;
  return `${Number.isInteger(p) ? p.toFixed(0) : p.toFixed(1)}%`;
}

/** Different rows of a check: compared minus identical, or the tier rows when present. */
export function differentRows(
  rowsCompared: number | null,
  rowsIdentical: number | null,
  byTier: MatchRows | null,
): number | null {
  if (byTier) return byTier.expected + byTier.review + byTier.extreme;
  return rowsCompared === null || rowsIdentical === null ? null : Math.max(0, rowsCompared - rowsIdentical);
}
