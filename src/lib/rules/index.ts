/**
 * Rules engine, layer 1 (SPEC_MONITORS_AND_RULES §6). Pure: no I/O, no framework imports.
 *
 * CONTRACT (fixed by the lead; the rules-engine agent implements it — other code imports only from here):
 *
 *   parseRuleSet(yaml: string): ParseResult
 *     ok: true  → { ruleSet: RuleSet, warnings: RuleIssue[] }
 *     ok: false → { errors: RuleIssue[], warnings: RuleIssue[] }      (errors block saving, §6.6)
 *
 *   classifyDefect(ruleSet: RuleSet | null, checkName: string, d: ClassifiableDefect): Classification
 *     ruleSet null → { tier: 'REVIEW', ruleName: null } (A2)
 *
 *   classify<T extends ClassifiableDefect>(ruleSet, checkName, defects: T[]): (T & Classification)[]
 */
export * from './tiers';
export * from './types';
export { parseRuleSet } from './parse';
export { classify, classifyDefect } from './evaluate';
export type { TransformContext } from './transforms';
export { DRY_RUN_EXAMPLES, reclassifiedRawCounts, reclassify, type ReclassifyResult, type StoredDifference, type TierChange } from './dry-run';
export { ruleSetContextWarnings, type RuleSetContext } from './context';
export { tierMatchStats, type ClassifiedDifference, type ColumnTierStats, type RowsByTier, type StoredMatchStats } from './match-stats';
