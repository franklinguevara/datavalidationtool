/**
 * Health rules (SPEC_FLOW_HEALTH §2.5): turn the facts of one stage event into problems with tiers.
 * Pure: no I/O.
 *
 * A stage event can have several problem facets at once (missing, out of order, count, totals, lag, values).
 * Each facet goes through the rules on its own, and the first rule that holds for the event and addresses
 * that facet wins (D-138). A rule addresses a facet when its condition names that facet (`source`/`target`
 * equal to `missing` or `overdue` for missing; `out_of_order`; `count_differs`; `totals_differ`;
 * `*_lag_minutes_gte`; `ending_differs`; `unmapped`; `use_rule_set` for values), or when it names none
 * (a catch-all such as `{ stage: delivered }`).
 *
 * Unmatched facets: with no `health_rules` at all, missing, out of order and ending differs are Extreme
 * (§2.2); with rules, unmatched progression problems are Review (MR A2). Count and totals differences,
 * and unmapped rows, are Review. Values keep the tier the monitor's rule set gave them. A lag is a problem
 * only when a rule says so.
 */
import Decimal from 'decimal.js';
import type { RuleTier } from '../rules/tiers';
import type { ConditionState, HealthCondition, HealthRule } from './types';

type Tier = 'MATCH' | RuleTier;
export type StageState = 'DONE' | 'PENDING' | 'MISSING' | 'WAITING' | 'NA';
export type Facet = 'missing' | 'outOfOrder' | 'countDiffers' | 'totalsDiffer' | 'lag' | 'value' | 'endingDiffers' | 'unmapped';

export interface StageFacts {
  kind: 'stage';
  stage: string;
  source: StageState;
  target: StageState;
  overdue: boolean;
  outOfOrder: boolean;
  /** Only for `many` stages with both systems done. */
  counts: { source: number; target: number } | null;
  totals: { source: Record<string, string>; target: Record<string, string> } | null;
  /** Target time − source time, minutes; null unless both are done. */
  targetLagMinutes: number | null;
  /** Worst value-comparison tier (`compare: true`). */
  valueTier: Tier | null;
  systems: { source: string; target: string };
}

export type HealthEvent =
  | StageFacts
  | { kind: 'ending'; detail: string }
  | { kind: 'unmapped'; stage: string; system: string };

export interface Verdict {
  facet: Facet;
  /** The rule that matched; null for a default. */
  rule: string | null;
  tier: RuleTier;
  kind: 'progression' | 'value';
  detail: string;
}

const RANK: Record<Tier, number> = { MATCH: 0, EXPECTED: 1, REVIEW: 2, EXTREME: 3 };

export function worstTier<T extends Tier>(tiers: readonly (T | null | undefined)[]): T | null {
  let worst: T | null = null;
  for (const t of tiers) if (t && (worst === null || RANK[t] > RANK[worst])) worst = t;
  return worst;
}

const STATE: Record<StageState, ConditionState | null> = { DONE: 'done', PENDING: 'pending', MISSING: 'missing', WAITING: null, NA: 'na' };

/** Totals differ beyond the tolerance: within when |s − t| ≤ abs or ≤ pct % of |s| (either is enough). */
export function totalsDiffer(totals: StageFacts['totals'], tolerance: { withinAbs?: string; withinPct?: string } = {}): string | null {
  if (!totals) return null;
  for (const field of Object.keys(totals.source).sort()) {
    const s = new Decimal(totals.source[field] ?? '0');
    const t = new Decimal(totals.target[field] ?? '0');
    const diff = s.minus(t).abs();
    if (diff.isZero()) continue;
    const absOk = tolerance.withinAbs !== undefined && diff.lte(tolerance.withinAbs);
    const pctOk = tolerance.withinPct !== undefined && diff.lte(s.abs().times(tolerance.withinPct).div(100));
    if (!absOk && !pctOk) return `${field} ${s.toFixed()} vs ${t.toFixed()}`;
  }
  return null;
}

function facetsOf(ev: HealthEvent): Facet[] {
  if (ev.kind === 'ending') return ['endingDiffers'];
  if (ev.kind === 'unmapped') return ['unmapped'];
  const out: Facet[] = [];
  if (ev.source === 'MISSING' || ev.target === 'MISSING') out.push('missing');
  if (ev.outOfOrder) out.push('outOfOrder');
  if (ev.counts && ev.counts.source !== ev.counts.target) out.push('countDiffers');
  if (totalsDiffer(ev.totals)) out.push('totalsDiffer');
  if (ev.targetLagMinutes) out.push('lag');
  if (ev.valueTier && ev.valueTier !== 'MATCH') out.push('value');
  return out;
}

/** Which facets a rule's condition addresses; empty = catch-all. */
function addressed(rule: HealthRule): Set<Facet> {
  const w = rule.when;
  const out = new Set<Facet>();
  if (w.source === 'missing' || w.target === 'missing' || w.overdue !== undefined) out.add('missing');
  if (w.outOfOrder !== undefined) out.add('outOfOrder');
  if (w.countDiffers !== undefined) out.add('countDiffers');
  if (w.totalsDiffer) out.add('totalsDiffer');
  if (w.targetLagMinutesGte !== undefined || w.sourceLagMinutesGte !== undefined) out.add('lag');
  if (w.endingDiffers !== undefined) out.add('endingDiffers');
  if (w.unmapped !== undefined) out.add('unmapped');
  if (rule.useRuleSet) out.add('value');
  return out;
}

/** Every predicate of the condition holds for the event. */
export function conditionHolds(w: HealthCondition, ev: HealthEvent): boolean {
  const stage = ev.kind === 'ending' ? null : ev.stage;
  if (w.stage !== undefined && w.stage !== stage) return false;
  if (w.endingDiffers !== undefined && w.endingDiffers !== (ev.kind === 'ending')) return false;
  if (w.unmapped !== undefined && w.unmapped !== (ev.kind === 'unmapped')) return false;
  if (ev.kind !== 'stage') {
    // Stage predicates cannot hold for an ending or an unmapped row.
    return [w.source, w.target, w.overdue, w.outOfOrder, w.countDiffers, w.totalsDiffer, w.targetLagMinutesGte, w.sourceLagMinutesGte].every((x) => x === undefined);
  }
  if (w.source !== undefined && w.source !== STATE[ev.source]) return false;
  if (w.target !== undefined && w.target !== STATE[ev.target]) return false;
  if (w.overdue !== undefined && w.overdue !== ev.overdue) return false;
  if (w.outOfOrder !== undefined && w.outOfOrder !== ev.outOfOrder) return false;
  if (w.countDiffers !== undefined && w.countDiffers !== Boolean(ev.counts && ev.counts.source !== ev.counts.target)) return false;
  if (w.totalsDiffer && !totalsDiffer(ev.totals, w.totalsDiffer)) return false;
  if (w.targetLagMinutesGte !== undefined && !(ev.targetLagMinutes !== null && ev.targetLagMinutes >= w.targetLagMinutesGte)) return false;
  if (w.sourceLagMinutesGte !== undefined && !(ev.targetLagMinutes !== null && -ev.targetLagMinutes >= w.sourceLagMinutesGte)) return false;
  return true;
}

function detailOf(facet: Facet, ev: HealthEvent): string {
  if (ev.kind === 'ending') return `Ended differently (${ev.detail})`;
  if (ev.kind === 'unmapped') return `${ev.system} row without a key map entry`;
  const { source, target } = ev.systems;
  switch (facet) {
    case 'missing':
      return ev.source === 'MISSING' && ev.target === 'MISSING' ? `Missing in ${source} and ${target}` : `Missing in ${ev.source === 'MISSING' ? source : target}`;
    case 'outOfOrder':
      return 'Done before its predecessor';
    case 'countDiffers':
      return `Count ${ev.counts!.source} in ${source} vs ${ev.counts!.target} in ${target}`;
    case 'totalsDiffer':
      return `Totals differ: ${totalsDiffer(ev.totals)}`;
    case 'lag': {
      const lag = ev.targetLagMinutes!;
      return lag > 0 ? `${target} ${lag} min after ${source}` : `${source} ${-lag} min after ${target}`;
    }
    default:
      return 'Values differ';
  }
}

function defaultTier(facet: Facet, ev: HealthEvent, hasRules: boolean): RuleTier | null {
  switch (facet) {
    case 'value':
      return ev.kind === 'stage' && ev.valueTier && ev.valueTier !== 'MATCH' ? ev.valueTier : null;
    case 'lag':
      return null;
    case 'missing':
    case 'outOfOrder':
    case 'endingDiffers':
      return hasRules ? 'REVIEW' : 'EXTREME';
    default:
      return 'REVIEW';
  }
}

/** One verdict per problem facet of the event (none when the event has no problem). */
export function evaluateHealth(rules: readonly HealthRule[] | null, ev: HealthEvent): Verdict[] {
  const verdicts: Verdict[] = [];
  for (const facet of facetsOf(ev)) {
    const rule = (rules ?? []).find((r) => {
      const a = addressed(r);
      return (a.size === 0 || a.has(facet)) && conditionHolds(r.when, ev);
    });
    const tier = rule ? (rule.useRuleSet ? defaultTier('value', ev, true) : rule.tier) : defaultTier(facet, ev, Boolean(rules?.length));
    if (!tier) continue;
    verdicts.push({ facet, rule: rule?.name ?? null, tier, kind: facet === 'value' ? 'value' : 'progression', detail: detailOf(facet, ev) });
  }
  return verdicts;
}
