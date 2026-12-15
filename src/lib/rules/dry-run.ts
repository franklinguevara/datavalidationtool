/**
 * Re-classifying stored differences (SPEC_MONITORS_AND_RULES §6.7, D-125). Pure. Used by the rule set dry
 * run ("Test against a run": unsaved YAML, nothing changes) and by "Apply current rules to this run".
 *
 * Only stored differences can be re-classified; a check whose differences were capped
 * (`defectsStored < defectCount`) keeps the tiers of the ones not stored, so its counts are partial and the
 * result says so.
 */
import { classifyDefect } from './evaluate';
import { addCounts, countTiers, zeroCounts, type RuleTier, type TierCounts } from './tiers';
import type { RuleSet } from './types';

export interface StoredDifference {
  id: string;
  checkName: string;
  type: string;
  key: Record<string, string | null> | null;
  column: string | null;
  sourceValue: string | null;
  targetValue: string | null;
  /** MISSING_IN_*: the stored row, for rules that test a missing row's values (D-142). */
  row?: Record<string, string | null> | null;
  /** The tier as classified at run time (analyst acceptances are not part of it). */
  tier: RuleTier;
  ruleName: string | null;
  /** An analyst decided its tier (MR §8): re-classification moves only the rules' tier underneath. */
  decided?: boolean;
}

export interface TierChange {
  id: string;
  checkName: string;
  type: string;
  key: Record<string, string | null> | null;
  column: string | null;
  sourceValue: string | null;
  targetValue: string | null;
  from: { tier: RuleTier; ruleName: string | null };
  to: { tier: RuleTier; ruleName: string | null };
}

export interface ReclassifyResult {
  /** Tier counts of the stored differences before → after. */
  before: TierCounts;
  after: TierCounts;
  byCheck: Record<string, { before: TierCounts; after: TierCounts }>;
  /** Number of differences whose tier or rule changes. */
  changed: number;
  /** Every change (callers show at most `DRY_RUN_EXAMPLES`). */
  changes: TierChange[];
}

export const DRY_RUN_EXAMPLES = 50;

export function reclassify(ruleSet: RuleSet | null, stored: readonly StoredDifference[]): ReclassifyResult {
  const byCheck: ReclassifyResult['byCheck'] = {};
  const changes: TierChange[] = [];
  const beforeTiers = new Map<string, RuleTier[]>();
  const afterTiers = new Map<string, RuleTier[]>();
  for (const d of stored) {
    const to = classifyDefect(ruleSet, d.checkName, d);
    (beforeTiers.get(d.checkName) ?? beforeTiers.set(d.checkName, []).get(d.checkName)!).push(d.tier);
    (afterTiers.get(d.checkName) ?? afterTiers.set(d.checkName, []).get(d.checkName)!).push(to.tier);
    if (to.tier !== d.tier || to.ruleName !== d.ruleName) {
      changes.push({
        id: d.id,
        checkName: d.checkName,
        type: d.type,
        key: d.key,
        column: d.column,
        sourceValue: d.sourceValue,
        targetValue: d.targetValue,
        from: { tier: d.tier, ruleName: d.ruleName },
        to: { tier: to.tier, ruleName: to.ruleName },
      });
    }
  }
  let before = zeroCounts();
  let after = zeroCounts();
  for (const [check, tiers] of beforeTiers) {
    const b = countTiers(tiers);
    const a = countTiers(afterTiers.get(check) ?? []);
    byCheck[check] = { before: b, after: a };
    before = addCounts(before, b);
    after = addCounts(after, a);
  }
  return { before, after, byCheck, changed: changes.length, changes };
}

/**
 * A check's new raw tier counts after re-classification: exact when every difference was stored, else the
 * old raw counts with the stored differences moved from their old to their new tier.
 */
export function reclassifiedRawCounts(oldRaw: TierCounts, check: { before: TierCounts; after: TierCounts }): TierCounts {
  return {
    expected: oldRaw.expected - check.before.expected + check.after.expected,
    review: oldRaw.review - check.before.review + check.after.review,
    extreme: oldRaw.extreme - check.before.extreme + check.after.extreme,
  };
}
