/**
 * First-match evaluation (SPEC_MONITORS_AND_RULES §6.3). Pure.
 */
import { numericHolds } from './numeric';
import { compileScope, scopeMatches, VALUE_MISMATCH, type CompiledScope } from './scope';
import { equalAfter, type TransformContext } from './transforms';
import type { Classification, ClassifiableDefect, Rule, RuleSet } from './types';

interface CompiledRule {
  rule: Rule;
  scope: CompiledScope;
}

const compiledCache = new WeakMap<RuleSet, CompiledRule[]>();

function compiled(ruleSet: RuleSet): CompiledRule[] {
  let c = compiledCache.get(ruleSet);
  if (!c) {
    c = ruleSet.rules.filter((r) => r.enabled).map((rule) => ({ rule, scope: compileScope(rule.when) }));
    compiledCache.set(ruleSet, c);
  }
  return c;
}

/** The rule's condition: none = always; equal_after / numeric hold only for value mismatches. */
function conditionHolds(rule: Rule, d: ClassifiableDefect, ctx: TransformContext): boolean {
  if (!rule.equalAfter && !rule.numeric) return true;
  if (d.type.toUpperCase() !== VALUE_MISMATCH) return false;
  if (rule.equalAfter) return equalAfter(d.sourceValue, d.targetValue, rule.equalAfter, ctx);
  return numericHolds(rule.numeric!, d.sourceValue, d.targetValue);
}

export function classifyDefect(ruleSet: RuleSet | null, checkName: string, d: ClassifiableDefect, ctx: TransformContext = {}): Classification {
  if (!ruleSet) return { tier: 'REVIEW', ruleName: null };
  for (const { rule, scope } of compiled(ruleSet)) {
    if (scopeMatches(scope, checkName, d) && conditionHolds(rule, d, ctx)) return { tier: rule.tier, ruleName: rule.name };
  }
  return { tier: ruleSet.unmatchedTier, ruleName: null };
}

export function classify<T extends ClassifiableDefect>(ruleSet: RuleSet | null, checkName: string, defects: T[], ctx: TransformContext = {}): (T & Classification)[] {
  return defects.map((d) => ({ ...d, ...classifyDefect(ruleSet, checkName, d, ctx) }));
}
