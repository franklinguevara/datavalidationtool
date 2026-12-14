import type { Classification, ClassifiableDefect, RuleSet } from './types';

/** STUB (lead): replaced by the rules-engine agent. */
export function classifyDefect(ruleSet: RuleSet | null, checkName: string, d: ClassifiableDefect): Classification {
  void checkName;
  void d;
  return { tier: ruleSet?.unmatchedTier ?? 'REVIEW', ruleName: null };
}

export function classify<T extends ClassifiableDefect>(ruleSet: RuleSet | null, checkName: string, defects: T[]): (T & Classification)[] {
  return defects.map((d) => ({ ...d, ...classifyDefect(ruleSet, checkName, d) }));
}
