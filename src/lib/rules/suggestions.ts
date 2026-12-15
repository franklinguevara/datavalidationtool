/**
 * Suggestion engine, layer 2 (SPEC_MONITORS_AND_RULES §9.3). Pure: no I/O, no framework or Prisma imports.
 *
 * Input: the analyst decisions of one project that are still in effect (the latest decision of each
 * difference, and the difference still has that tier). Output: rule suggestions for groups of consistent
 * decisions, and the groups where analysts disagree. Suggestions are proposals only: a person accepts each
 * one, and accepting writes a new rule set version (hard rule; §9.4).
 */
import { isMap, isScalar, isSeq, parseDocument, type Node } from 'yaml';
import { classifyDefect } from './evaluate';
import { parseRuleSet } from './parse';
import { cleanStep, describePattern, numericDifference, patternRule, primaryPattern } from './patterns';
import type { RuleTier } from './tiers';
import type { ClassifiableDefect, Rule, RuleIssue, RuleSet, Transform } from './types';

export interface DecisionEvidence {
  id: string;
  runId: string;
  monitorId: string | null;
  checkName: string;
  column: string | null;
  defectType: string;
  toTier: RuleTier;
  patterns: readonly string[];
  reason: string;
  bulkGroupId: string | null;
  createdAt: Date;
  sourceValue: string | null;
  targetValue: string | null;
  authorName: string;
}

export interface SuggestionConfig {
  minEvidence: number;
  minRuns: number;
  now: Date;
  /** A decision for another tier within this many days blocks the group (§9.3 step 2). */
  conflictDays?: number;
}

export interface Tolerance {
  measure: 'abs' | 'pct';
  /** The proposed threshold: the largest observed difference rounded up to a clean step. */
  value: string;
  max: string;
  /** Observed differences, ascending (at most 200). */
  observed: string[];
}

export interface ProposedSuggestion {
  checkName: string;
  column: string | null;
  pattern: string;
  tier: RuleTier;
  /** Evidence: decisions, a bulk action counting once per run (§9.3 step 3). */
  evidence: number;
  runs: number;
  decisionIds: string[];
  /** Up to 10, newest first. */
  exampleDecisionIds: string[];
  monitorIds: string[];
  ruleName: string;
  /** One rule as a YAML list item, ready to paste into `rules:`. */
  yaml: string;
  tolerance: Tolerance | null;
}

export interface DecisionConflict {
  checkName: string;
  column: string | null;
  pattern: string;
  tiers: { tier: RuleTier; decisions: number; lastAt: Date }[];
  exampleDecisionIds: string[];
}

const DAY = 86_400_000;
const MAX_EXAMPLES = 10;
const MAX_OBSERVED = 200;

const groupKey = (checkName: string, column: string | null, pattern: string) => JSON.stringify([checkName, column, pattern]);

/** §9.3: groups → suggestions (thresholds met, no recent conflict) and conflicts ("Decisions disagree"). */
export function buildSuggestions(
  decisions: readonly DecisionEvidence[],
  cfg: SuggestionConfig,
): { suggestions: ProposedSuggestion[]; conflicts: DecisionConflict[] } {
  const conflictSince = cfg.now.getTime() - (cfg.conflictDays ?? 90) * DAY;
  // (check, column, pattern) → tier → decisions
  const byKey = new Map<string, Map<RuleTier, DecisionEvidence[]>>();
  for (const d of decisions) {
    const k = groupKey(d.checkName, d.column, primaryPattern(d.patterns));
    const tiers = byKey.get(k) ?? byKey.set(k, new Map()).get(k)!;
    (tiers.get(d.toTier) ?? tiers.set(d.toTier, []).get(d.toTier)!).push(d);
  }

  const suggestions: ProposedSuggestion[] = [];
  const conflicts: DecisionConflict[] = [];
  for (const [k, tiers] of byKey) {
    const [checkName, column, pattern] = JSON.parse(k) as [string, string | null, string];
    const recent = [...tiers].filter(([, ds]) => ds.some((d) => d.createdAt.getTime() >= conflictSince)).map(([t]) => t);
    if (tiers.size > 1 && recent.length > 0) {
      const all = [...tiers.values()].flat().sort(newestFirst);
      conflicts.push({
        checkName,
        column,
        pattern,
        tiers: [...tiers].map(([tier, ds]) => ({ tier, decisions: ds.length, lastAt: new Date(Math.max(...ds.map((d) => d.createdAt.getTime()))) })),
        exampleDecisionIds: all.slice(0, MAX_EXAMPLES).map((d) => d.id),
      });
    }
    for (const [tier, ds] of tiers) {
      // Blocked by a recent decision for another tier of the same difference kind.
      if (recent.some((t) => t !== tier)) continue;
      const evidence = new Set(ds.map((d) => (d.bulkGroupId ? `${d.runId}|${d.bulkGroupId}` : d.id))).size;
      const runs = new Set(ds.map((d) => d.runId)).size;
      if (evidence < cfg.minEvidence || runs < cfg.minRuns) continue;
      const proposed = proposeRule(checkName, column, pattern, tier, ds);
      if (!proposed) continue;
      const sorted = [...ds].sort(newestFirst);
      suggestions.push({
        checkName,
        column,
        pattern,
        tier,
        evidence,
        runs,
        decisionIds: sorted.map((d) => d.id),
        exampleDecisionIds: sorted.slice(0, MAX_EXAMPLES).map((d) => d.id),
        monitorIds: [...new Set(ds.map((d) => d.monitorId).filter((m): m is string => m !== null))],
        ...proposed,
      });
    }
  }
  return { suggestions, conflicts };
}

function newestFirst(a: DecisionEvidence, b: DecisionEvidence) {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : 1);
}

// ── Rule generation ──────────────────────────────────────────────────────────

const q = (s: string) => JSON.stringify(s); // a JSON string is a valid double-quoted YAML scalar

function transformYaml(t: Transform): string {
  switch (t.op) {
    case 'strip_leading':
    case 'strip_trailing':
    case 'remove_chars':
      return `{ ${t.op}: ${q(t.arg)} }`;
    case 'round':
    case 'truncate':
    case 'time_shift_hours':
      return `{ ${t.op}: ${t.arg} }`;
    case 'replace':
      return `{ replace: { pattern: ${q(t.pattern)}, with: ${q(t.with)} } }`;
    default:
      return t.op;
  }
}

function authorsNote(ds: readonly DecisionEvidence[]): string {
  const names = [...new Set(ds.map((d) => d.authorName))];
  const shown = names.slice(0, 3).join(', ');
  const more = names.length > 3 ? ` and ${names.length - 3} other${names.length - 3 === 1 ? '' : 's'}` : '';
  return `Suggested from ${ds.length} decision${ds.length === 1 ? '' : 's'} by ${shown}${more}`;
}

function proposeRule(
  checkName: string,
  column: string | null,
  pattern: string,
  tier: RuleTier,
  ds: readonly DecisionEvidence[],
): { ruleName: string; yaml: string; tolerance: Tolerance | null } | null {
  const pr = patternRule(pattern);
  if (!pr) return null;
  const when = [`checks: [${q(checkName)}]`];
  if (pr.kind === 'defect_type') when.push(`defect_types: [${pr.defectType}]`);
  else if (column !== null) when.push(`columns: [${q(column)}]`);
  let condition: string | null = null;
  let tolerance: Tolerance | null = null;
  if (pr.kind === 'equal_after') condition = `equal_after: [${pr.chain.map(transformYaml).join(', ')}]`;
  if (pr.kind === 'numeric') {
    const observed = ds
      .map((d) => numericDifference(pr.measure, d.sourceValue, d.targetValue))
      .filter((v): v is string => v !== null)
      .sort((a, b) => Number(a) - Number(b) || (a < b ? -1 : 1));
    if (!observed.length) return null;
    const max = observed.reduce((m, v) => (Number(v) > Number(m) ? v : m));
    const value = cleanStep(max);
    tolerance = { measure: pr.measure, value, max, observed: observed.slice(-MAX_OBSERVED) };
    condition = `numeric: { ${pr.measure === 'abs' ? 'within_abs' : 'within_pct'}: ${value} }`;
  }
  const subject = pr.kind === 'defect_type' ? pr.defectType.toLowerCase().replace(/_/g, ' ') : (column ?? 'value');
  const how = pr.kind === 'defect_type' ? '' : `: ${describePattern(pattern)}${tolerance ? ` (≤ ${tolerance.value}${tolerance.measure === 'pct' ? '%' : ''})` : ''}`;
  const ruleName = `${checkName} · ${subject}${how} → ${tier.toLowerCase()}`;
  const lines = [`- name: ${q(ruleName)}`, `  when: { ${when.join(', ')} }`];
  if (condition) lines.push(`  ${condition}`);
  lines.push(`  tier: ${tier.toLowerCase()}`, `  note: ${q(authorsNote(ds))}`);
  return { ruleName, yaml: lines.join('\n') + '\n', tolerance };
}

// ── Rule snippets, impact and position ───────────────────────────────────────

/** Parses one rule written as a YAML list item (or a bare mapping). Normalizer names are not in scope here. */
export function parseRuleSnippet(snippet: string): { ok: true; rule: Rule } | { ok: false; errors: RuleIssue[] } {
  const item = snippetNode(snippet);
  if (!item.ok) return item;
  const doc = parseDocument('version: 1\nname: suggestion\nrules: []\n');
  (doc.get('rules') as { items: unknown[] }).items.push(item.node);
  const r = parseRuleSet(doc.toString());
  if (!r.ok) return { ok: false, errors: r.errors };
  if (r.ruleSet.rules.length !== 1) return { ok: false, errors: [{ severity: 'error', message: 'Write exactly one rule.' }] };
  return { ok: true, rule: r.ruleSet.rules[0]! };
}

function snippetNode(snippet: string): { ok: true; node: Node } | { ok: false; errors: RuleIssue[] } {
  const doc = parseDocument(snippet);
  if (doc.errors.length) return { ok: false, errors: [{ severity: 'error', message: `Invalid YAML: ${doc.errors[0]!.message.split('\n')[0]}` }] };
  const c = doc.contents;
  if (isMap(c)) return { ok: true, node: c };
  if (isSeq(c) && c.items.length === 1 && isMap(c.items[0])) return { ok: true, node: c.items[0] as Node };
  return { ok: false, errors: [{ severity: 'error', message: 'Write exactly one rule (a list item starting with "- name:").' }] };
}

/** Whether `rule` would classify this difference (scope matches and its condition holds). */
export function ruleCatches(rule: Rule, checkName: string, d: ClassifiableDefect): boolean {
  const solo: RuleSet = { version: 1, name: '', unmatchedTier: 'REVIEW', rules: [{ ...rule, enabled: true }] };
  return classifyDefect(solo, checkName, d).ruleName === rule.name;
}

/**
 * §9.3 step 4: the proposed position in a rule set — directly before the first enabled rule that would
 * otherwise catch these differences; after the last rule when none would.
 */
export function proposedPosition(ruleSet: RuleSet, examples: readonly (ClassifiableDefect & { checkName: string })[]): { index: number; before: string | null } {
  for (let i = 0; i < ruleSet.rules.length; i++) {
    const r = ruleSet.rules[i]!;
    if (r.enabled && examples.some((e) => ruleCatches(r, e.checkName, e))) return { index: i, before: r.name };
  }
  return { index: ruleSet.rules.length, before: null };
}

/**
 * Inserts one rule (a YAML list item) into a rule set's `rules:` at `position`, keeping the rest of the file
 * (comments and formatting) as written. Throws on a snippet that is not exactly one rule.
 */
export function insertRule(ruleSetYaml: string, snippet: string, position: number): string {
  const item = snippetNode(snippet);
  if (!item.ok) throw new Error(item.errors[0]!.message);
  const doc = parseDocument(ruleSetYaml);
  if (doc.errors.length || !isMap(doc.contents)) throw new Error('The rule set YAML is not valid');
  let rules = doc.get('rules', true);
  if (!rules || (isScalar(rules) && rules.value === null)) {
    doc.set('rules', doc.createNode([]));
    rules = doc.get('rules', true);
  }
  if (!isSeq(rules)) throw new Error('The rule set has no rules list');
  rules.flow = false;
  rules.items.splice(Math.max(0, Math.min(position, rules.items.length)), 0, item.node);
  return doc.toString();
}
