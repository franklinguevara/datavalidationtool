/**
 * Tiers and tier-based statuses (SPEC_MONITORS_AND_RULES §5, A3). Pure: no I/O, safe for client components.
 * Shared contract between the rules engine, run classification and the report UI.
 */

export const TIERS = ['MATCH', 'EXPECTED', 'REVIEW', 'EXTREME'] as const;
export type Tier = (typeof TIERS)[number];
/** Tiers a rule (or `unmatched_tier`) can assign: never MATCH (A2). */
export type RuleTier = Exclude<Tier, 'MATCH'>;

/** Display / failing order (§12.5): Extreme → Review → Expected → Match. */
export const TIER_DISPLAY_ORDER: readonly Tier[] = ['EXTREME', 'REVIEW', 'EXPECTED', 'MATCH'];

const RANK: Record<Tier, number> = { MATCH: 0, EXPECTED: 1, REVIEW: 2, EXTREME: 3 };

export function tierRank(t: Tier): number {
  return RANK[t];
}

export interface TierCounts {
  expected: number;
  review: number;
  extreme: number;
}

/**
 * What `CheckResult.tierCounts` stores: exact counts over ALL defects of the check (stored and capped).
 * Top level = current counts (Phase 2 acceptances count as Expected); `raw` = as classified by the rules.
 */
export interface StoredTierCounts extends TierCounts {
  raw: TierCounts;
}

export const zeroCounts = (): TierCounts => ({ expected: 0, review: 0, extreme: 0 });

export function addCounts(a: TierCounts, b: TierCounts): TierCounts {
  return { expected: a.expected + b.expected, review: a.review + b.review, extreme: a.extreme + b.extreme };
}

export function countTiers(tiers: Iterable<RuleTier>): TierCounts {
  const c = zeroCounts();
  for (const t of tiers) {
    if (t === 'EXPECTED') c.expected++;
    else if (t === 'REVIEW') c.review++;
    else c.extreme++;
  }
  return c;
}

/** A defect accepted through Phase 2 (`status: ACCEPTED`) counts as Expected; otherwise its stored tier. */
export function effectiveTier(d: { tier: RuleTier | null; status?: 'OPEN' | 'ACCEPTED' | string | null }): RuleTier | null {
  if (d.status === 'ACCEPTED') return 'EXPECTED';
  return d.tier;
}

/** Worst tier among the counts; no defects = MATCH. */
export function worstTier(c: TierCounts): Tier {
  if (c.extreme > 0) return 'EXTREME';
  if (c.review > 0) return 'REVIEW';
  if (c.expected > 0) return 'EXPECTED';
  return 'MATCH';
}

export type TierRunStatus = 'PASSED' | 'PASSED_WITH_EXCEPTIONS' | 'NEEDS_REVIEW' | 'FAILED';

/** A3: any Extreme → FAILED; else any Review → NEEDS_REVIEW; else any Expected → PASSED_WITH_EXCEPTIONS; else PASSED. */
export function runTierStatus(checks: readonly TierCounts[]): TierRunStatus {
  const total = checks.reduce(addCounts, zeroCounts());
  switch (worstTier(total)) {
    case 'EXTREME':
      return 'FAILED';
    case 'REVIEW':
      return 'NEEDS_REVIEW';
    case 'EXPECTED':
      return 'PASSED_WITH_EXCEPTIONS';
    default:
      return 'PASSED';
  }
}

/**
 * §7.1 per-tier capping: keep at most `max` items, Extreme first, then Review, then Expected, so the
 * important differences are never dropped by the cap. The kept items stay in their original order.
 */
export function capPerTier<T extends { tier: RuleTier }>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  const keep = new Set<number>();
  for (const tier of ['EXTREME', 'REVIEW', 'EXPECTED'] as const) {
    for (let i = 0; i < items.length && keep.size < max; i++) if (items[i]!.tier === tier) keep.add(i);
  }
  return items.filter((_, i) => keep.has(i));
}
