/**
 * Run and check statuses from tiers (SPEC_MONITORS_AND_RULES §5, A3; D-122). Pure.
 *
 * A check is ERROR when it could not run, otherwise its worst tier: EXTREME, REVIEW, EXPECTED or PASS
 * (only Match). A run is ERROR when any check errored or there were no checks (SPEC §8.1, kept), otherwise
 * FAILED (any Extreme), NEEDS_REVIEW (any Review), PASSED_WITH_EXCEPTIONS (only Expected) or PASSED.
 * `status` uses the current tiers (after analyst changes), `rawStatus` the tiers as the run computed them.
 */
import { worstTier, type TierCounts } from '@/lib/rules/tiers';

export const CHECK_STATUSES = ['PASS', 'EXPECTED', 'REVIEW', 'EXTREME', 'ERROR'] as const;
export type TierCheckStatus = (typeof CHECK_STATUSES)[number];
export type FinishedRunStatus = 'PASSED' | 'PASSED_WITH_EXCEPTIONS' | 'NEEDS_REVIEW' | 'FAILED' | 'ERROR';

/** Null counts (a check that could not run) → ERROR. */
export function checkStatusFromTiers(counts: TierCounts | null): TierCheckStatus {
  if (!counts) return 'ERROR';
  const w = worstTier(counts);
  return w === 'MATCH' ? 'PASS' : w;
}

const RANK: Record<TierCheckStatus, number> = { PASS: 0, EXPECTED: 1, REVIEW: 2, EXTREME: 3, ERROR: 4 };

export function runStatusFromChecks(checks: readonly TierCheckStatus[]): FinishedRunStatus {
  if (checks.length === 0) return 'ERROR';
  const worst = checks.reduce<TierCheckStatus>((w, s) => (RANK[s] > RANK[w] ? s : w), 'PASS');
  switch (worst) {
    case 'ERROR':
      return 'ERROR';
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

/** Run counters: passed = no open differences (PASS, EXPECTED), failed = open differences (REVIEW, EXTREME). */
export function checkCounters(checks: readonly TierCheckStatus[]): { passed: number; failed: number; errored: number } {
  return {
    passed: checks.filter((s) => s === 'PASS' || s === 'EXPECTED').length,
    failed: checks.filter((s) => s === 'REVIEW' || s === 'EXTREME').length,
    errored: checks.filter((s) => s === 'ERROR').length,
  };
}

/** Run statuses that still have open differences: signing off needs the "open defects understood" confirmation. */
export const OPEN_DIFFERENCE_RUN_STATUSES: readonly string[] = ['FAILED', 'NEEDS_REVIEW'];
