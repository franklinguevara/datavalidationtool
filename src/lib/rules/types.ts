import type { RuleTier } from './tiers';

/** A transform step (§6.5): a bare name (`trim`) or a one-key object (`{ round: 4 }`). Validated by the parser. */
export type Transform =
  | { op: 'trim' | 'collapse_spaces' | 'lower' | 'upper' | 'digits_only' | 'alnum_only' | 'strip_leading_zeros' | 'date_only' | 'null_equals_empty' }
  | { op: 'strip_leading' | 'strip_trailing' | 'remove_chars'; arg: string }
  | { op: 'round' | 'truncate'; arg: number }
  | { op: 'time_shift_hours'; arg: number }
  /** FH §3: translate the source value through a named table (the `id_translation` check of a flow monitor run). */
  | { op: 'map'; arg: string }
  | { op: 'replace'; pattern: string; with: string };

/** §6.4. Decimal strings for the thresholds (compared with decimal.js, never floats). */
export interface NumericCondition {
  within_abs?: string;
  within_pct?: string;
  abs_diff_gte?: string;
  pct_diff_gte?: string;
  /** `or_within_*` given: the two within_* tests combine with OR instead of AND. */
  combine: 'and' | 'or';
}

export interface RuleScope {
  checks?: string[];
  columns?: string[];
  defect_types?: string[];
  source_matches?: string;
  target_matches?: string;
  /** D-116: exact row keys (column → value); used by rules migrated from Phase 2 acceptance rules. */
  keys?: Record<string, string | null>[];
}

export interface Rule {
  name: string;
  when: RuleScope;
  equalAfter?: Transform[];
  numeric?: NumericCondition;
  tier: RuleTier;
  enabled: boolean;
  note?: string;
  /** 1-based line of the rule in the YAML, for messages. */
  line?: number;
}

export interface RuleSet {
  version: 1;
  name: string;
  description?: string;
  unmatchedTier: 'REVIEW' | 'EXTREME';
  rules: Rule[];
  /** Named transform chains from `normalizers:` (already resolved into each rule's `equalAfter`). */
  normalizers?: Record<string, Transform[]>;
}

export interface RuleIssue {
  severity: 'error' | 'warning';
  message: string;
  /** 1-based line in the YAML when known. */
  line?: number;
  ruleName?: string;
}

export type ParseResult =
  | { ok: true; ruleSet: RuleSet; warnings: RuleIssue[] }
  | { ok: false; errors: RuleIssue[]; warnings: RuleIssue[] };

/** What the engine needs from a difference (compatible with `Defect` from src/lib/compare). */
export interface ClassifiableDefect {
  type: string;
  column: string | null;
  sourceValue: string | null;
  targetValue: string | null;
  /** Key column values (keyed comparisons); needed only by `when.keys`. */
  key?: Record<string, string | null> | null;
  /** MISSING_IN_*: the row on the side that has it; lets `columns` + `source_matches`/`target_matches` test its values (D-142). */
  row?: Record<string, string | null> | null;
}

export interface Classification {
  tier: RuleTier;
  /** Null when no rule applied (unmatched_tier). */
  ruleName: string | null;
}
