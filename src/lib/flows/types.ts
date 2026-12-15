/**
 * Flow definitions (SPEC_FLOW_HEALTH §2), normalized from YAML. Pure types: no I/O.
 * Durations are minutes; numeric thresholds stay decimal strings (compared with decimal.js, never floats).
 */
import type { RuleTier } from '../rules/tiers';

export type StageSide = 'both' | 'source_only' | 'target_only';
export type KeyMapConnection = 'bridge' | 'source' | 'target';
/** Health rule state conditions (§2.5). */
export type ConditionState = 'done' | 'pending' | 'missing' | 'na';
export type AttributeValue = string | number | boolean | null;

export interface FlowKeyMap {
  connection: KeyMapConnection;
  check: string;
  key: string;
  sourceId: string;
  targetId: string;
  startedAt: string;
  attributes: string[];
}

export interface FlowStage {
  id: string;
  label: string;
  /** Null for a `from_key_map` stage. */
  check: string | null;
  side: StageSide;
  /** `source_id`, `target_id` or a key map attribute: the stage is done when that key map field is present. */
  fromKeyMap: string | null;
  time: string | null;
  after: string | null;
  withinMinutes: number | null;
  cardinality: 'one' | 'many';
  lineKey: string | null;
  totals: string[];
  repeatable: boolean;
  appliesTo: Record<string, AttributeValue> | null;
  compare: boolean;
  enabled: boolean;
}

export interface FlowEnding {
  name: string;
  /** `complete`: reached when `whenStageDone` is done. `cancel`: reached when the `check` returns a row. */
  kind: 'complete' | 'cancel';
  whenStageDone: string | null;
  check: string | null;
  time: string | null;
  fromAnyStage: boolean;
  /** Cancel-type endings: the other system must show the same ending within this many minutes (default 60). */
  withinMinutes: number | null;
}

export interface FlowCorrections {
  check: string;
  time: string;
  reopensForMinutes: number;
}

export interface HealthCondition {
  stage?: string;
  source?: ConditionState;
  target?: ConditionState;
  overdue?: boolean;
  outOfOrder?: boolean;
  endingDiffers?: boolean;
  countDiffers?: boolean;
  totalsDiffer?: { withinAbs?: string; withinPct?: string };
  targetLagMinutesGte?: number;
  sourceLagMinutesGte?: number;
  unmapped?: boolean;
}

export interface HealthRule {
  name: string;
  when: HealthCondition;
  /** Null when `useRuleSet` (the tier comes from the value comparison). */
  tier: RuleTier | null;
  useRuleSet: boolean;
}

export interface FlowDefinition {
  version: 1;
  flow: string;
  label: string;
  entity: string;
  trackForMinutes: number;
  systems: { source: string; target: string };
  keyMap: FlowKeyMap;
  stages: FlowStage[];
  endings: FlowEnding[];
  corrections: FlowCorrections | null;
  /** Null = the defaults of §2.2 (missing-overdue and out-of-order Extreme, values from the rule set). */
  healthRules: HealthRule[] | null;
}

export interface FlowIssue {
  severity: 'error' | 'warning';
  message: string;
  /** 1-based line in the YAML when known. */
  line?: number;
}

export type FlowParseResult =
  | { ok: true; flow: FlowDefinition; warnings: FlowIssue[] }
  | { ok: false; errors: FlowIssue[]; warnings: FlowIssue[] };

/** What validation can check against the monitor that uses the flow (§2.6). */
export interface FlowContext {
  /** Check names of the monitor's query set. */
  checkNames?: readonly string[];
  /** Whether the monitor has a rule set (for `compare: true`). */
  hasRuleSet?: boolean;
}
