import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { ServiceError } from '@/lib/projects/errors';
import { parseRuleSet } from '@/lib/rules/parse';
import { describePattern } from '@/lib/rules/patterns';
import {
  buildSuggestions,
  insertRule,
  parseRuleSnippet,
  proposedPosition,
  ruleCatches,
  type DecisionConflict,
  type DecisionEvidence,
  type ProposedSuggestion,
  type Tolerance,
} from '@/lib/rules/suggestions';
import { effectiveTier, type RuleTier } from '@/lib/rules/tiers';
import { audit, type AuditCtx } from './audit';
import { parseOrThrow, updateRuleSetTx } from './rule-sets';
import type { RuleSetScope, SuggestionScope } from './scope';

/**
 * Rule suggestions (SPEC_MONITORS_AND_RULES §9.3–9.4, D-133). `refreshSuggestions` is the job run after each
 * run and each decision: it rebuilds the project's suggestions from the decisions still in effect. A
 * suggestion is never applied by DVT: a person accepts it (a new rule set version), dismisses it (muted until
 * its evidence doubles) or snoozes it (30 days). Every review action is audited in its transaction.
 */

type Tx = Prisma.TransactionClient;
const DAY = 86_400_000;
const IMPACT_DAYS = 30;
const IMPACT_SCAN_MAX = 50_000;
const actorId = (by: AuditCtx) => ('label' in by.actor ? (by.actor.userId ?? null) : (by.actor.user?.id ?? null));
const ruleTier = (t: string | null): RuleTier | null => (t === null || t === 'MATCH' ? null : (t as RuleTier));

export interface ImpactPreview {
  /** Differences currently Review in the last 30 days that the rule would move to another tier. */
  differences: number;
  runs: number;
  days: number;
  /** Review differences of this check looked at (at most 50,000). */
  scanned: number;
  truncated: boolean;
}

/**
 * The decisions of the project that are still in effect: the latest one of each difference, on a report
 * that is not deleted, and the difference still has that tier (reopening or a later change withdraws it).
 * A decision whose run was purged by retention stays: it is history the team agreed on.
 */
async function decisionsInEffect(projectId: string): Promise<DecisionEvidence[]> {
  const rows = await prisma.analystDecision.findMany({ where: { projectId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!latest.has(r.defectId)) latest.set(r.defectId, r);
  const ids = [...latest.keys()];
  const defects = new Map<string, { tier: RuleTier | null; status: string; deleted: boolean }>();
  for (let i = 0; i < ids.length; i += 5000) {
    const found = await prisma.defect.findMany({
      where: { id: { in: ids.slice(i, i + 5000) } },
      select: { id: true, tier: true, status: true, checkResult: { select: { run: { select: { deletedAt: true } } } } },
    });
    for (const d of found) defects.set(d.id, { tier: ruleTier(d.tier), status: d.status, deleted: d.checkResult.run.deletedAt !== null });
  }
  const authorIds = [...new Set([...latest.values()].map((d) => d.authorUserId))];
  const users = await prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));
  const out: DecisionEvidence[] = [];
  for (const d of latest.values()) {
    const now = defects.get(d.defectId);
    if (now && (now.deleted || effectiveTier(now) !== d.toTier)) continue;
    out.push({
      id: d.id,
      runId: d.runId,
      monitorId: d.monitorId,
      checkName: d.checkName,
      column: d.column,
      defectType: d.defectType,
      toTier: d.toTier as RuleTier,
      patterns: d.patterns,
      reason: d.reason,
      bulkGroupId: d.bulkGroupId,
      createdAt: d.createdAt,
      sourceValue: d.sourceValue,
      targetValue: d.targetValue,
      authorName: names.get(d.authorUserId) ?? 'a former user',
    });
  }
  return out;
}

/** §9.3 step 4: Review differences of the last 30 days the proposed rule would move to its tier. */
async function impactOf(projectId: string, s: ProposedSuggestion, now: Date): Promise<ImpactPreview> {
  const parsed = parseRuleSnippet(s.yaml);
  const empty: ImpactPreview = { differences: 0, runs: 0, days: IMPACT_DAYS, scanned: 0, truncated: false };
  if (!parsed.ok || s.tier === 'REVIEW') return empty;
  const structural = s.pattern.startsWith('struct:');
  const candidates = await prisma.defect.findMany({
    where: {
      tier: 'REVIEW',
      status: 'OPEN',
      ...(structural ? { type: s.pattern.slice('struct:'.length) } : { column: s.column }),
      checkResult: { checkName: s.checkName, run: { projectId, deletedAt: null, startedAt: { gte: new Date(now.getTime() - IMPACT_DAYS * DAY) } } },
    },
    select: { type: true, column: true, sourceValue: true, targetValue: true, checkResult: { select: { runId: true } } },
    take: IMPACT_SCAN_MAX + 1,
  });
  const truncated = candidates.length > IMPACT_SCAN_MAX;
  const scanned = candidates.slice(0, IMPACT_SCAN_MAX);
  const caught = scanned.filter((d) => ruleCatches(parsed.rule, s.checkName, d));
  return { differences: caught.length, runs: new Set(caught.map((d) => d.checkResult.runId)).size, days: IMPACT_DAYS, scanned: scanned.length, truncated };
}

/** Rule sets used by the monitors that produced the evidence (§9.3 step 4). */
async function targetRuleSets(projectId: string, monitorIds: string[]): Promise<string[]> {
  if (!monitorIds.length) return [];
  const monitors = await prisma.monitor.findMany({ where: { id: { in: monitorIds }, projectId, ruleSetId: { not: null } }, select: { ruleSetId: true } });
  return [...new Set(monitors.map((m) => m.ruleSetId!))].sort();
}

const sameGroup = (s: { checkName: string; column: string | null; pattern: string; tier: RuleTier }) => ({
  checkName: s.checkName,
  column: s.column,
  pattern: s.pattern,
  proposedTier: s.tier,
});

/**
 * Rebuilds the project's suggestions (§9.3). New groups become OPEN; OPEN ones are refreshed or removed when
 * they no longer qualify; a snoozed one reopens after its date; a dismissed one reopens when its evidence has
 * doubled; an accepted one is left as it is. Never touches rule sets.
 */
export async function refreshSuggestions(projectId: string, now = new Date()): Promise<{ open: number; conflicts: number }> {
  const e = env();
  const decisions = await decisionsInEffect(projectId);
  const { suggestions, conflicts } = buildSuggestions(decisions, { minEvidence: e.DVT_SUGGESTION_MIN_EVIDENCE, minRuns: e.DVT_SUGGESTION_MIN_RUNS, now });
  const enriched = await Promise.all(
    suggestions.map(async (s) => ({ s, impact: await impactOf(projectId, s, now), targets: await targetRuleSets(projectId, s.monitorIds) })),
  );
  await prisma.$transaction(async (tx) => {
    const existing = await tx.ruleSuggestion.findMany({ where: { projectId } });
    const key = (x: { checkName: string; column: string | null; pattern: string; proposedTier: string }) => JSON.stringify([x.checkName, x.column, x.pattern, x.proposedTier]);
    const byKey = new Map(existing.map((x) => [key(x), x]));
    const seen = new Set<string>();
    for (const { s, impact, targets } of enriched) {
      const k = key(sameGroup(s));
      seen.add(k);
      const data = {
        proposedYaml: s.yaml,
        evidenceCount: s.evidence,
        runCount: s.runs,
        exampleDecisionIds: s.exampleDecisionIds,
        impactPreview: impact as unknown as Prisma.InputJsonValue,
        targetRuleSetIds: targets,
        tolerance: (s.tolerance ?? undefined) as Prisma.InputJsonValue | undefined,
      };
      const row = byKey.get(k);
      if (!row) {
        await tx.ruleSuggestion.create({ data: { projectId, ...sameGroup(s), ...data } });
        continue;
      }
      if (row.status === 'ACCEPTED') continue;
      const reopen =
        (row.status === 'SNOOZED' && (!row.snoozedUntil || row.snoozedUntil <= now)) ||
        (row.status === 'DISMISSED' && s.evidence >= 2 * (row.dismissedEvidence ?? 0));
      await tx.ruleSuggestion.update({
        where: { id: row.id },
        data: { ...data, ...(reopen ? { status: 'OPEN', snoozedUntil: null, dismissedEvidence: null, resolvedById: null, resolvedAt: null } : {}) },
      });
    }
    const stale = existing.filter((x) => x.status === 'OPEN' && !seen.has(key(x))).map((x) => x.id);
    if (stale.length) await tx.ruleSuggestion.deleteMany({ where: { id: { in: stale } } });
  });
  return { open: await prisma.ruleSuggestion.count({ where: { projectId, status: 'OPEN' } }), conflicts: conflicts.length };
}

/** Best effort: a failed refresh is logged and retried after the next run or decision. */
export async function refreshSuggestionsSafely(projectId: string): Promise<void> {
  try {
    await refreshSuggestions(projectId);
  } catch (err) {
    logger.error({ projectId, err: err instanceof Error ? err.message : String(err) }, 'could not refresh rule suggestions');
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────

async function decisionExamples(ids: string[]) {
  if (!ids.length) return new Map<string, ExampleDecision>();
  const rows = await prisma.analystDecision.findMany({ where: { id: { in: ids } } });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.authorUserId))] } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        runId: r.runId,
        defectId: r.defectId,
        checkName: r.checkName,
        column: r.column,
        defectType: r.defectType,
        fromTier: r.fromTier as RuleTier,
        toTier: r.toTier as RuleTier,
        reason: r.reason,
        sourceValue: r.sourceValue,
        targetValue: r.targetValue,
        author: names.get(r.authorUserId) ?? 'a former user',
        createdAt: r.createdAt.toISOString(),
      },
    ]),
  );
}

export interface ExampleDecision {
  id: string;
  runId: string;
  defectId: string;
  checkName: string;
  column: string | null;
  defectType: string;
  fromTier: RuleTier;
  toTier: RuleTier;
  reason: string;
  sourceValue: string | null;
  targetValue: string | null;
  author: string;
  createdAt: string;
}

/**
 * `GET /api/projects/:id/suggestions`: open, snoozed and dismissed suggestions with examples, impact, target
 * rule sets and the proposed position in each; the last accepted ones; and the groups where decisions
 * disagree (computed now, not stored). Rule set YAML is not returned (`ruleSet:read` is separate).
 */
export async function listSuggestions(projectId: string, now = new Date()) {
  const rows = await prisma.ruleSuggestion.findMany({
    where: { projectId, status: { not: 'ACCEPTED' } },
    orderBy: [{ evidenceCount: 'desc' }, { createdAt: 'asc' }],
  });
  const accepted = await prisma.ruleSuggestion.findMany({ where: { projectId, status: 'ACCEPTED' }, orderBy: { resolvedAt: 'desc' }, take: 20 });
  const e = env();
  const { conflicts } = buildSuggestions(await decisionsInEffect(projectId), { minEvidence: e.DVT_SUGGESTION_MIN_EVIDENCE, minRuns: e.DVT_SUGGESTION_MIN_RUNS, now });
  const examples = await decisionExamples([...new Set([...rows.flatMap((r) => r.exampleDecisionIds), ...conflicts.flatMap((c) => c.exampleDecisionIds)])]);
  const ruleSets = await prisma.ruleSet.findMany({ where: { projectId }, select: { id: true, name: true, version: true, yaml: true }, orderBy: { name: 'asc' } });
  const parsedSets = new Map(ruleSets.map((rs) => [rs.id, parseRuleSet(rs.yaml)]));
  const resolvers = await prisma.user.findMany({
    where: { id: { in: [...new Set([...rows, ...accepted].map((r) => r.resolvedById).filter((x): x is string => !!x))] } },
    select: { id: true, name: true },
  });
  const resolver = new Map(resolvers.map((u) => [u.id, u.name]));

  // A snooze that has run out counts as open until the next refresh rewrites it.
  const statusOf = (r: (typeof rows)[number]) => (r.status === 'SNOOZED' && r.snoozedUntil && r.snoozedUntil <= now ? 'OPEN' : r.status);
  const view = (r: (typeof rows)[number]) => {
    const ex = r.exampleDecisionIds.map((id) => examples.get(id)).filter((x): x is ExampleDecision => !!x);
    const classifiable = ex.map((d) => ({ checkName: d.checkName, type: d.defectType, column: d.column, sourceValue: d.sourceValue, targetValue: d.targetValue }));
    // Every rule set of the project can receive it; the targets (used by the evidence's monitors) come first.
    const positions = ruleSets.map((rs) => {
      const p = parsedSets.get(rs.id)!;
      const pos = p.ok ? proposedPosition(p.ruleSet, classifiable) : { index: 0, before: null };
      return { ruleSetId: rs.id, name: rs.name, version: rs.version, target: r.targetRuleSetIds.includes(rs.id), rules: p.ok ? p.ruleSet.rules.map((x) => x.name) : [], position: pos.index, before: pos.before };
    });
    positions.sort((a, b) => Number(b.target) - Number(a.target));
    return {
      id: r.id,
      status: statusOf(r),
      checkName: r.checkName,
      column: r.column,
      pattern: r.pattern,
      patternLabel: describePattern(r.pattern),
      proposedTier: r.proposedTier as RuleTier,
      proposedYaml: r.proposedYaml,
      evidenceCount: r.evidenceCount,
      runCount: r.runCount,
      examples: ex,
      impactPreview: r.impactPreview as unknown as ImpactPreview,
      tolerance: (r.tolerance ?? null) as Tolerance | null,
      ruleSets: positions,
      snoozedUntil: r.snoozedUntil?.toISOString() ?? null,
      resolvedReason: r.resolvedReason,
      resolvedBy: r.resolvedById ? (resolver.get(r.resolvedById) ?? 'a former user') : null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  };
  const conflictView = (c: DecisionConflict) => ({
    checkName: c.checkName,
    column: c.column,
    pattern: c.pattern,
    patternLabel: describePattern(c.pattern),
    tiers: c.tiers.map((t) => ({ ...t, lastAt: t.lastAt.toISOString() })),
    examples: c.exampleDecisionIds.map((id) => examples.get(id)).filter((x): x is ExampleDecision => !!x),
  });
  const rsName = new Map(ruleSets.map((rs) => [rs.id, rs.name]));
  return {
    suggestions: rows.map(view),
    accepted: accepted.map((r) => ({
      id: r.id,
      checkName: r.checkName,
      column: r.column,
      patternLabel: describePattern(r.pattern),
      proposedTier: r.proposedTier as RuleTier,
      ruleSet: r.acceptedRuleSetId ? (rsName.get(r.acceptedRuleSetId) ?? null) : null,
      version: r.acceptedVersion,
      resolvedBy: r.resolvedById ? (resolver.get(r.resolvedById) ?? 'a former user') : null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
    })),
    conflicts: conflicts.map(conflictView),
    open: rows.filter((r) => statusOf(r) === 'OPEN').length,
  };
}

export async function openSuggestionCount(projectId: string): Promise<number> {
  return prisma.ruleSuggestion.count({ where: { projectId, status: 'OPEN' } });
}

// ── Review actions (§9.4) ───────────────────────────────────────────────────

async function reviewable(tx: Tx, suggestionId: string) {
  const s = await tx.ruleSuggestion.findUniqueOrThrow({ where: { id: suggestionId } });
  if (s.status === 'ACCEPTED') throw new ServiceError(409, 'ALREADY_ACCEPTED', 'This suggestion was already accepted');
  return s;
}

const label = (scope: SuggestionScope, s: { checkName: string; column: string | null }) => `${scope.projectName} / ${s.checkName}${s.column ? ` / ${s.column}` : ''}`;

/**
 * Accept: inserts the (possibly edited) rule into the chosen rule set at the chosen position, validates the
 * whole rule set (§6.6) and writes its next version; the suggestion becomes ACCEPTED. One transaction, audited
 * `ruleSet.updated` and `suggestion.accepted`. The new rule applies to future runs only.
 */
export async function acceptSuggestion(
  scope: SuggestionScope,
  target: RuleSetScope,
  input: { yaml?: string; position?: number; changeNote?: string },
  by: AuditCtx,
) {
  if (target.projectId !== scope.projectId) throw new ServiceError(404, 'NOT_FOUND', 'Rule set not found in this project');
  return prisma.$transaction(async (tx) => {
    const s = await reviewable(tx, scope.suggestionId);
    const rs = await tx.ruleSet.findUniqueOrThrow({ where: { id: target.ruleSetId }, select: { yaml: true, version: true } });
    const snippet = input.yaml ?? s.proposedYaml;
    const snippetCheck = parseRuleSnippet(snippet);
    let position = input.position;
    if (position === undefined) {
      const parsedSet = parseRuleSet(rs.yaml);
      const ex = await tx.analystDecision.findMany({ where: { id: { in: s.exampleDecisionIds } } });
      position = parsedSet.ok
        ? proposedPosition(parsedSet.ruleSet, ex.map((d) => ({ checkName: d.checkName, type: d.defectType, column: d.column, sourceValue: d.sourceValue, targetValue: d.targetValue }))).index
        : 0;
    }
    let yaml: string;
    try {
      yaml = insertRule(rs.yaml, snippet, position);
    } catch (e) {
      throw new ServiceError(422, 'VALIDATION', e instanceof Error ? e.message : 'The rule could not be added', {
        errors: snippetCheck.ok ? [] : snippetCheck.errors,
        warnings: [],
      });
    }
    const parsed = parseOrThrow(yaml);
    const ruleName = snippetCheck.ok ? snippetCheck.rule.name : null;
    const changeNote = input.changeNote?.trim() || `Accepted rule suggestion${ruleName ? `: ${ruleName}` : ''}`.slice(0, 500);
    const result = await updateRuleSetTx(tx, target, { yaml, changeNote }, parsed, by);
    const now = new Date();
    await tx.ruleSuggestion.update({
      where: { id: s.id },
      data: { status: 'ACCEPTED', resolvedById: actorId(by), resolvedAt: now, acceptedRuleSetId: target.ruleSetId, acceptedVersion: result.version, snoozedUntil: null },
    });
    await audit(tx, {
      ...by,
      action: 'suggestion.accepted',
      buId: scope.buId,
      target: { type: 'ruleSuggestion', id: s.id, label: label(scope, s) },
      details: {
        ruleSet: target.ruleSetName,
        ruleSetId: target.ruleSetId,
        version: { before: rs.version, after: result.version },
        position,
        rule: ruleName,
        edited: snippet !== s.proposedYaml,
        pattern: s.pattern,
        tier: s.proposedTier,
        evidence: s.evidenceCount,
        runs: s.runCount,
      },
    });
    return { id: s.id, ruleSetId: target.ruleSetId, version: result.version, position, warnings: result.warnings };
  });
}

/** Dismiss: muted until its evidence doubles (§9.4). */
export async function dismissSuggestion(scope: SuggestionScope, reason: string, by: AuditCtx) {
  return prisma.$transaction(async (tx) => {
    const s = await reviewable(tx, scope.suggestionId);
    await tx.ruleSuggestion.update({
      where: { id: s.id },
      data: { status: 'DISMISSED', resolvedReason: reason, dismissedEvidence: s.evidenceCount, resolvedById: actorId(by), resolvedAt: new Date(), snoozedUntil: null },
    });
    await audit(tx, {
      ...by,
      action: 'suggestion.dismissed',
      buId: scope.buId,
      target: { type: 'ruleSuggestion', id: s.id, label: label(scope, s) },
      details: { reason, pattern: s.pattern, tier: s.proposedTier, evidence: s.evidenceCount, mutedUntilEvidence: s.evidenceCount * 2 },
    });
    return { id: s.id, status: 'DISMISSED' as const };
  });
}

/** Snooze: hidden from the open list until the date (default 30 days). */
export async function snoozeSuggestion(scope: SuggestionScope, days: number, by: AuditCtx) {
  return prisma.$transaction(async (tx) => {
    const s = await reviewable(tx, scope.suggestionId);
    const until = new Date(Date.now() + days * DAY);
    await tx.ruleSuggestion.update({ where: { id: s.id }, data: { status: 'SNOOZED', snoozedUntil: until, resolvedById: actorId(by), resolvedAt: new Date() } });
    await audit(tx, {
      ...by,
      action: 'suggestion.snoozed',
      buId: scope.buId,
      target: { type: 'ruleSuggestion', id: s.id, label: label(scope, s) },
      details: { days, until: until.toISOString(), pattern: s.pattern, tier: s.proposedTier, evidence: s.evidenceCount },
    });
    return { id: s.id, status: 'SNOOZED' as const, snoozedUntil: until.toISOString() };
  });
}
