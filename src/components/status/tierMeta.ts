import { CheckCheck, CheckCircle2, CircleDashed, Eye, OctagonAlert, type LucideIcon } from 'lucide-react';
import { t } from '@/i18n/en';
import { TIER_DISPLAY_ORDER, type StoredTierCounts, type Tier, type TierCounts } from '@/lib/rules/tiers';

/**
 * SPEC_MONITORS_AND_RULES §12.1: how a difference tier looks and reads. Match uses the pass colour,
 * Extreme the fail colour; Expected and Review have their own tokens. A null tier (recorded before
 * deviation rules) reads "Not classified".
 */
export type TierKey = Tier | 'NONE';

export interface TierMeta {
  key: TierKey;
  label: string;
  description: string;
  Icon: LucideIcon;
  text: string;
  bg: string;
  solid: string;
  /** Failing order (§12.5): Extreme 0 → Review 1 → Expected 2 → Match 3; unclassified last. */
  rank: number;
}

const DEF: Record<TierKey, Omit<TierMeta, 'key' | 'label' | 'description'>> = {
  EXTREME: { Icon: OctagonAlert, text: 'text-status-fail', bg: 'bg-status-fail-bg', solid: 'bg-status-fail', rank: 0 },
  REVIEW: { Icon: Eye, text: 'text-tier-review', bg: 'bg-tier-review-bg', solid: 'bg-tier-review', rank: 1 },
  EXPECTED: { Icon: CheckCheck, text: 'text-tier-expected', bg: 'bg-tier-expected-bg', solid: 'bg-tier-expected', rank: 2 },
  MATCH: { Icon: CheckCircle2, text: 'text-status-pass', bg: 'bg-status-pass-bg', solid: 'bg-status-pass', rank: 3 },
  NONE: { Icon: CircleDashed, text: 'text-status-skipped', bg: 'bg-status-skipped-bg', solid: 'bg-status-skipped', rank: 4 },
};

export function tierMeta(tier: string | null | undefined): TierMeta {
  const key = (tier && tier in DEF ? tier : 'NONE') as TierKey;
  return { key, ...t.tiers[key], ...DEF[key] };
}

/** Sort comparator: Extreme → Review → Expected → Match → not classified. */
export const byTier = (a: string | null | undefined, b: string | null | undefined) => tierMeta(a).rank - tierMeta(b).rank;

/** Tiers with a non-zero count, in failing order, for chips and summaries. Match is never counted. */
export function tierCountList(c: TierCounts): { tier: Exclude<Tier, 'MATCH'>; count: number }[] {
  const by = { EXTREME: c.extreme, REVIEW: c.review, EXPECTED: c.expected } as const;
  return TIER_DISPLAY_ORDER.filter((x): x is Exclude<Tier, 'MATCH'> => x !== 'MATCH').map((tier) => ({ tier, count: by[tier] })).filter((x) => x.count > 0);
}

/** Parse the stored JSON defensively: old rows are null, and the shape is not enforced by the database. */
export function readTierCounts(v: unknown): StoredTierCounts | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  if (!('expected' in o) && !('review' in o) && !('extreme' in o)) return null;
  const raw = (o.raw && typeof o.raw === 'object' ? o.raw : o) as Record<string, unknown>;
  return { expected: n(o.expected), review: n(o.review), extreme: n(o.extreme), raw: { expected: n(raw.expected), review: n(raw.review), extreme: n(raw.extreme) } };
}
