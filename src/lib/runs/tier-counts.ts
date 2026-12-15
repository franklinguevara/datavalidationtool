/**
 * Tier counts of a check result (SPEC_MONITORS_AND_RULES §5, §7.1 on the current data model). Pure.
 *
 * `raw` counts every difference of the check as the rules classified it (exact, beyond the defect cap).
 * Only stored defects can be decided (MR §8) or accepted (Phase 2), so the current counts are the raw counts
 * with the stored defects swapped from their raw tier (`rawTier` when a decision changed `tier`) to their
 * effective tier (ACCEPTED counts as EXPECTED).
 */
import { effectiveTier, type RuleTier, type StoredTierCounts, type TierCounts } from '@/lib/rules/tiers';

export interface StoredDefectTier {
  /** Current tier (an analyst decision sets it). */
  tier: RuleTier | 'MATCH' | null;
  /** The rules' tier when a decision changed `tier`; null/absent = `tier` is the rules' tier. */
  rawTier?: RuleTier | 'MATCH' | null;
  status?: string | null;
  /** How many defects this entry stands for (a grouped query); default 1. */
  n?: number;
}

const KEY = { EXPECTED: 'expected', REVIEW: 'review', EXTREME: 'extreme' } as const;

export function currentTierCounts(raw: TierCounts, stored: readonly StoredDefectTier[]): StoredTierCounts {
  const current = { expected: raw.expected, review: raw.review, extreme: raw.extreme };
  for (const d of stored) {
    const raw = d.rawTier ?? d.tier;
    if (d.tier === null || d.tier === 'MATCH' || raw === null || raw === 'MATCH') continue;
    const n = d.n ?? 1;
    current[KEY[raw]] -= n;
    current[KEY[effectiveTier({ tier: d.tier, status: d.status })!]] += n;
  }
  return { ...current, raw: { expected: raw.expected, review: raw.review, extreme: raw.extreme } };
}

/** Reads `CheckResult.tierCounts` (JSON); null for unclassified or malformed values. */
export function readTierCounts(v: unknown): StoredTierCounts | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const counts = (x: unknown): TierCounts | null => {
    if (!x || typeof x !== 'object') return null;
    const c = x as Record<string, unknown>;
    return typeof c.expected === 'number' && typeof c.review === 'number' && typeof c.extreme === 'number'
      ? { expected: c.expected, review: c.review, extreme: c.extreme }
      : null;
  };
  const top = counts(o);
  const raw = counts(o.raw);
  return top && raw ? { ...top, raw } : null;
}
