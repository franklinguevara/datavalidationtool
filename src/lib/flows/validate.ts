/**
 * Meaning checks of a structurally valid flow document (SPEC_FLOW_HEALTH §2.6) and normalization into a
 * FlowDefinition. Pure: no I/O. Imported by parse.ts, which supplies YAML line numbers.
 */
import type { RuleTier } from '../rules/tiers';
import { parseDuration, type Path } from './duration';
import type { FlowDocument } from './schema';
import type { FlowContext, FlowDefinition, FlowEnding, FlowIssue, FlowParseResult, FlowStage, HealthCondition, HealthRule } from './types';

const TIERS: Record<string, RuleTier> = { expected: 'EXPECTED', review: 'REVIEW', extreme: 'EXTREME' };
const SYNC_LAG_MINUTES = 30;
/** D-138: the other system has this long to show the same cancel-type ending. */
export const DEFAULT_ENDING_WITHIN = 60;
const DURATION_HINT = 'must be a duration such as 45m, 2h or 3d';

type LineAt = (path: Path, key?: string) => number | undefined;

export function formatMinutes(min: number): string {
  return min % 60 === 0 ? `${min / 60}h` : `${min}m`;
}

export function validateFlow(doc: FlowDocument, ctx: FlowContext, lineAt: LineAt = () => undefined): FlowParseResult {
  const errors: FlowIssue[] = [];
  const warnings: FlowIssue[] = [];
  const error = (message: string, path: Path) => errors.push({ severity: 'error', message, line: lineAt(path) });
  const warn = (message: string, path: Path) => warnings.push({ severity: 'warning', message, line: lineAt(path) });
  const checks = ctx.checkNames ? new Set(ctx.checkNames) : null;
  const needCheck = (check: string, what: string, path: Path) => {
    if (checks && !checks.has(check)) error(`${what} ${JSON.stringify(check)} is not a check of the monitor's query set`, path);
  };

  const trackFor = parseDuration(doc.track_for);
  if (trackFor === null) error(`track_for ${DURATION_HINT}`, ['track_for']);

  // Key map.
  const km = doc.key_map;
  const attributes = km.attributes ?? [];
  const keyMapFields = ['source_id', 'target_id', ...attributes];
  needCheck(km.check, 'key_map.check', ['key_map', 'check']);

  // Stages, in order: `after` must name an earlier stage, so there are no cycles.
  if (doc.stages.length < 2) error('A flow needs at least 2 stages', ['stages']);
  const seen = new Map<string, number>();
  const allIds = new Set(doc.stages.map((s) => s.id));
  const stages: FlowStage[] = [];
  doc.stages.forEach((s, i) => {
    const at = (k: string): Path => ['stages', i, k];
    const label = `Stage ${JSON.stringify(s.id)}`;
    if (seen.has(s.id)) error(`Duplicate stage id ${JSON.stringify(s.id)}`, at('id'));
    if (!s.check && !s.from_key_map) error(`${label} needs a check or from_key_map`, ['stages', i]);
    if (s.check && s.from_key_map) error(`${label}: use either check or from_key_map, not both`, at('from_key_map'));
    if (s.check && !s.time) error(`${label}: a stage with a check needs time (its timestamp column)`, ['stages', i]);
    if (s.from_key_map && !keyMapFields.includes(s.from_key_map)) {
      error(`${label}: from_key_map ${JSON.stringify(s.from_key_map)} is not a key map field (${keyMapFields.join(', ')})`, at('from_key_map'));
    }
    if (s.after !== undefined) {
      if (!allIds.has(s.after)) error(`${label}: after refers to unknown stage ${JSON.stringify(s.after)}`, at('after'));
      else if (!seen.has(s.after)) error(`${label}: after must name an earlier stage (${JSON.stringify(s.after)} is not before it)`, at('after'));
    }
    let within: number | null = null;
    if (s.within !== undefined) {
      within = parseDuration(s.within);
      if (within === null) error(`${label}: within ${DURATION_HINT}`, at('within'));
      else if (within < SYNC_LAG_MINUTES) warn(`${label}: within ${s.within.trim()} is under 30 minutes; reference data and SmartDrops sync can lag 15–30 minutes (C9)`, at('within'));
      if (s.after === undefined) error(`${label}: within needs after (the stage it is measured from)`, at('within'));
    }
    const cardinality = s.cardinality ?? 'one';
    if (cardinality === 'many' && !s.line_key) error(`${label}: cardinality many needs line_key`, at('cardinality'));
    if (s.totals?.length && cardinality !== 'many') error(`${label}: totals need cardinality many`, at('totals'));
    for (const attr of Object.keys(s.applies_to ?? {})) {
      if (!attributes.includes(attr)) error(`${label}: applies_to uses ${JSON.stringify(attr)}, which is not a key map attribute`, at('applies_to'));
    }
    // A disabled stage's check may not exist yet (A2: switched on once confirmed).
    if (s.check && s.enabled !== false) needCheck(s.check, `${label}: check`, at('check'));
    if (s.enabled === false) warn(`${label} is disabled (enabled: false)`, at('enabled'));
    seen.set(s.id, i);
    stages.push({
      id: s.id,
      label: s.label,
      check: s.check ?? null,
      side: s.side ?? 'both',
      fromKeyMap: s.from_key_map ?? null,
      time: s.time ?? null,
      after: s.after ?? null,
      withinMinutes: within,
      cardinality,
      lineKey: s.line_key ?? null,
      totals: s.totals ?? [],
      repeatable: s.repeatable ?? false,
      appliesTo: s.applies_to ?? null,
      compare: s.compare ?? false,
      enabled: s.enabled ?? true,
    });
  });

  // Endings: at least one `when_stage_done`; the others are cancellation-type (check + time).
  const endings: FlowEnding[] = [];
  for (const [name, e] of Object.entries(doc.endings)) {
    const at: Path = ['endings', name];
    const label = `Ending ${JSON.stringify(name)}`;
    let within: number | null = null;
    if (e.within !== undefined) {
      within = parseDuration(e.within);
      if (within === null) error(`${label}: within ${DURATION_HINT}`, [...at, 'within']);
      if (e.when_stage_done) error(`${label}: within applies to cancel-type endings; a when_stage_done ending uses its stage's within`, [...at, 'within']);
    }
    if (e.when_stage_done && e.check) error(`${label}: use either when_stage_done or check, not both`, at);
    else if (e.when_stage_done) {
      if (!allIds.has(e.when_stage_done)) error(`${label}: when_stage_done refers to unknown stage ${JSON.stringify(e.when_stage_done)}`, [...at, 'when_stage_done']);
      endings.push({ name, kind: 'complete', whenStageDone: e.when_stage_done, check: null, time: null, fromAnyStage: e.from_any_stage ?? false, withinMinutes: null });
    } else if (e.check && e.time) {
      needCheck(e.check, `${label}: check`, [...at, 'check']);
      endings.push({ name, kind: 'cancel', whenStageDone: null, check: e.check, time: e.time, fromAnyStage: e.from_any_stage ?? false, withinMinutes: within ?? DEFAULT_ENDING_WITHIN });
    } else error(`${label} needs when_stage_done, or check and time`, at);
  }
  if (!Object.values(doc.endings).some((e) => e.when_stage_done)) error('endings need at least one when_stage_done ending', ['endings']);

  // Corrections.
  let corrections: FlowDefinition['corrections'] = null;
  if (doc.corrections) {
    const reopens = parseDuration(doc.corrections.reopens_for);
    if (reopens === null) error(`corrections.reopens_for ${DURATION_HINT}`, ['corrections', 'reopens_for']);
    needCheck(doc.corrections.check, 'corrections: check', ['corrections', 'check']);
    corrections = { check: doc.corrections.check, time: doc.corrections.time, reopensForMinutes: reopens ?? 0 };
  }

  // Health rules.
  let healthRules: HealthRule[] | null = null;
  if (doc.health_rules) {
    const names = new Set<string>();
    healthRules = doc.health_rules.map((r, i) => {
      const label = `Health rule ${JSON.stringify(r.name)}`;
      if (names.has(r.name)) error(`Duplicate health rule name ${JSON.stringify(r.name)}`, ['health_rules', i, 'name']);
      names.add(r.name);
      const useRuleSet = r.use_rule_set ?? false;
      if (useRuleSet && r.tier) error(`${label}: use_rule_set takes its tier from the rule set; remove tier`, ['health_rules', i, 'tier']);
      if (!useRuleSet && !r.tier) error(`${label} needs a tier (or use_rule_set: true)`, ['health_rules', i]);
      const w = r.when ?? {};
      if (w.stage !== undefined && !allIds.has(w.stage)) error(`${label}: stage ${JSON.stringify(w.stage)} is not a stage of this flow`, ['health_rules', i, 'when', 'stage']);
      if (w.totals_differ && w.totals_differ.within_abs === undefined && w.totals_differ.within_pct === undefined) {
        error(`${label}: totals_differ needs within_abs or within_pct`, ['health_rules', i, 'when', 'totals_differ']);
      }
      const when: HealthCondition = {};
      if (w.stage !== undefined) when.stage = w.stage;
      if (w.source !== undefined) when.source = w.source;
      if (w.target !== undefined) when.target = w.target;
      if (w.overdue !== undefined) when.overdue = w.overdue;
      if (w.out_of_order !== undefined) when.outOfOrder = w.out_of_order;
      if (w.ending_differs !== undefined) when.endingDiffers = w.ending_differs;
      if (w.count_differs !== undefined) when.countDiffers = w.count_differs;
      if (w.totals_differ) {
        when.totalsDiffer = {};
        if (w.totals_differ.within_abs !== undefined) when.totalsDiffer.withinAbs = w.totals_differ.within_abs;
        if (w.totals_differ.within_pct !== undefined) when.totalsDiffer.withinPct = w.totals_differ.within_pct;
      }
      if (w.target_lag_minutes_gte !== undefined) when.targetLagMinutesGte = w.target_lag_minutes_gte;
      if (w.source_lag_minutes_gte !== undefined) when.sourceLagMinutesGte = w.source_lag_minutes_gte;
      if (w.unmapped !== undefined) when.unmapped = w.unmapped;
      return { name: r.name, when, tier: r.tier ? TIERS[r.tier]! : null, useRuleSet };
    });
  }

  // Values compared without a rule set: every difference is Review (MR A2).
  const comparing = stages.filter((s) => s.compare && s.enabled).map((s) => s.id);
  if (ctx.hasRuleSet === false && comparing.length) {
    warn(`Stages ${comparing.join(', ')} compare values, but the monitor has no rule set: every difference is Review`, ['stages']);
  }

  // track_for against the longest chain of time limits to each complete ending (a warning, D-137).
  if (trackFor !== null && !errors.length) {
    const chain = new Map<string, number>();
    for (const s of stages) chain.set(s.id, (s.after ? (chain.get(s.after) ?? 0) : 0) + (s.withinMinutes ?? 0));
    for (const e of endings) {
      const longest = e.whenStageDone ? chain.get(e.whenStageDone) : undefined;
      if (longest !== undefined && longest > trackFor) {
        warn(
          `track_for (${doc.track_for.trim()}) is shorter than the longest time-limit chain to the ${JSON.stringify(e.name)} ending (${formatMinutes(longest)}): orders that use every limit would time out as Broken first`,
          ['track_for'],
        );
      }
    }
  }

  if (errors.length) return { ok: false, errors, warnings };
  return {
    ok: true,
    warnings,
    flow: {
      version: 1,
      flow: doc.flow,
      label: doc.label,
      entity: doc.entity,
      trackForMinutes: trackFor!,
      systems: { source: doc.systems.source, target: doc.systems.target },
      keyMap: { connection: km.connection, check: km.check, key: km.key, sourceId: km.source_id, targetId: km.target_id, startedAt: km.started_at, attributes },
      stages,
      endings,
      corrections,
      healthRules,
    },
  };
}
