/**
 * Check table filters on the run report (SPEC_MONITORS_AND_RULES §12.5): each check falls in one group —
 * its worst tier, or "couldn't run" — shown in failing order Extreme → Couldn't run → Review → Expected →
 * Match. Pure.
 */
import { worstTier, zeroCounts, type TierCounts } from '@/lib/rules/tiers';

export const CHECK_FILTERS = ['EXTREME', 'ERROR', 'REVIEW', 'EXPECTED', 'MATCH'] as const;
export type CheckFilter = (typeof CHECK_FILTERS)[number];

export interface FilterableCheck {
  rawStatus: string;
  tierCounts: TierCounts | null;
}

export function checkGroup(r: FilterableCheck): CheckFilter {
  if (r.rawStatus === 'ERROR') return 'ERROR';
  return worstTier(r.tierCounts ?? zeroCounts());
}

/** Groups with at least one check, in failing order. */
export function checkFilterCounts(
  results: readonly FilterableCheck[],
): { filter: CheckFilter; count: number }[] {
  const n = new Map<CheckFilter, number>();
  for (const r of results) n.set(checkGroup(r), (n.get(checkGroup(r)) ?? 0) + 1);
  return CHECK_FILTERS.filter((f) => n.has(f)).map((filter) => ({ filter, count: n.get(filter)! }));
}

export function parseCheckFilter(v: string | undefined | null): CheckFilter | null {
  return v && (CHECK_FILTERS as readonly string[]).includes(v) ? (v as CheckFilter) : null;
}
