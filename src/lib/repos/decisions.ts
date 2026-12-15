import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { ServiceError } from '@/lib/projects/errors';
import { detectPatterns, primaryPattern } from '@/lib/rules/patterns';
import { effectiveTier, type RuleTier } from '@/lib/rules/tiers';
import type { DecisionInput } from '@/lib/validation/decisions';
import { audit, type AuditCtx } from './audit';
import { recomputeEffective } from './reports';
import type { RunScope } from './scope';

/**
 * Analyst decisions (SPEC_MONITORS_AND_RULES §8, D-132). A decision sets the tier of one stored difference of
 * one run: `tier` takes the decided tier and `rawTier` keeps the rules' tier, so re-classification and raw
 * counts still see what the rules said. Deciding Expected is accepting (status ACCEPTED, Phase 2 §0.3);
 * Review or Extreme reopens. Each changed difference gets an `AnalystDecision` with its patterns and values;
 * the check and run statuses are recomputed and `defect.tierSet` is audited in the same transaction.
 */

type Tx = Prisma.TransactionClient;

const VALUE_MAX = 1000;
const truncate = (v: string | null) => (v === null ? null : v.length > VALUE_MAX ? v.slice(0, VALUE_MAX) : v);
const actorId = (by: AuditCtx) => ('label' in by.actor ? (by.actor.userId ?? null) : (by.actor.user?.id ?? null));

const DEFECT_SELECT = {
  id: true,
  type: true,
  column: true,
  sourceValue: true,
  targetValue: true,
  tier: true,
  rawTier: true,
  status: true,
  patterns: true,
  checkResultId: true,
  checkResult: { select: { checkName: true } },
} as const;

type DecidableDefect = Prisma.DefectGetPayload<{ select: typeof DEFECT_SELECT }>;

const ruleTier = (t: string | null): RuleTier | null => (t === null || t === 'MATCH' ? null : (t as RuleTier));

/** Patterns of a difference: stored at run time for Review differences (§7.2), detected now for the others. */
export function patternsOf(d: { type: string; column: string | null; sourceValue: string | null; targetValue: string | null; patterns: string[] }): string[] {
  return d.patterns.length ? d.patterns : detectPatterns(d);
}

async function selectDefects(tx: Tx, runId: string, input: DecisionInput): Promise<{ defects: DecidableDefect[]; pattern: string | null }> {
  if ('defectIds' in input) {
    const ids = [...new Set(input.defectIds)];
    const defects = await tx.defect.findMany({ where: { id: { in: ids }, checkResult: { runId } }, select: DEFECT_SELECT });
    if (defects.length !== ids.length) throw new ServiceError(404, 'NOT_FOUND', 'Some differences are not part of this run');
    return { defects, pattern: null };
  }
  const anchor = await tx.defect.findFirst({ where: { id: input.samePatternOf, checkResult: { runId } }, select: DEFECT_SELECT });
  if (!anchor) throw new ServiceError(404, 'NOT_FOUND', 'Difference not found in this run');
  const pattern = primaryPattern(patternsOf(anchor));
  const candidates = await tx.defect.findMany({
    where: { checkResultId: anchor.checkResultId, column: anchor.column, type: anchor.type },
    select: DEFECT_SELECT,
  });
  return { defects: candidates.filter((d) => primaryPattern(patternsOf(d)) === pattern), pattern };
}

export interface DecisionOutcome {
  /** Differences whose tier changed (one decision each). */
  changed: number;
  /** Already at the chosen tier: no decision recorded. */
  unchanged: number;
  /** Tiers they came from. */
  from: Partial<Record<RuleTier, number>>;
  bulkGroupId: string | null;
}

/**
 * Applies one decision to the given differences inside `tx` (no audit: callers audit their own action).
 * Differences already at `toTier` are left alone.
 */
export async function applyDecisions(
  tx: Tx,
  run: { runId: string; projectId: string; monitorId: string | null },
  defects: readonly DecidableDefect[],
  toTier: RuleTier,
  reason: string,
  by: AuditCtx,
): Promise<DecisionOutcome> {
  const userId = actorId(by) ?? 'system';
  const now = new Date();
  const changed = defects.filter((d) => effectiveTier({ tier: ruleTier(d.tier), status: d.status }) !== toTier);
  const bulkGroupId = changed.length > 1 ? randomUUID() : null;
  const from: Partial<Record<RuleTier, number>> = {};

  // Updates grouped by the rules' tier underneath (deciding back to it clears rawTier).
  const byRaw = new Map<string, string[]>();
  const patternsById = new Map<string, string[]>();
  for (const d of changed) {
    const raw = d.rawTier ?? d.tier;
    const key = raw === toTier ? '' : (raw ?? '');
    (byRaw.get(key) ?? byRaw.set(key, []).get(key)!).push(d.id);
    const f = effectiveTier({ tier: ruleTier(d.tier), status: d.status }) ?? 'REVIEW';
    from[f] = (from[f] ?? 0) + 1;
    if (!d.patterns.length) patternsById.set(d.id, detectPatterns(d));
  }
  const status =
    toTier === 'EXPECTED'
      ? { status: 'ACCEPTED' as const, acceptedById: userId, acceptedAt: now, acceptanceReason: reason, acceptedByRuleId: null }
      : { status: 'OPEN' as const, acceptedById: null, acceptedAt: null, acceptanceReason: null, acceptedByRuleId: null };
  for (const [raw, ids] of byRaw) {
    await tx.defect.updateMany({ where: { id: { in: ids } }, data: { tier: toTier, rawTier: raw === '' ? null : (raw as RuleTier), ...status } });
  }
  // Patterns go on the difference too (§7.2), grouped to keep the writes few.
  const byPatterns = new Map<string, string[]>();
  for (const [id, p] of patternsById) {
    const k = JSON.stringify(p);
    (byPatterns.get(k) ?? byPatterns.set(k, []).get(k)!).push(id);
  }
  for (const [k, ids] of byPatterns) await tx.defect.updateMany({ where: { id: { in: ids } }, data: { patterns: JSON.parse(k) as string[] } });

  if (changed.length) {
    await tx.analystDecision.createMany({
      data: changed.map((d) => ({
        projectId: run.projectId,
        monitorId: run.monitorId,
        runId: run.runId,
        defectId: d.id,
        checkName: d.checkResult.checkName,
        column: d.column,
        defectType: d.type,
        fromTier: effectiveTier({ tier: ruleTier(d.tier), status: d.status }) ?? 'REVIEW',
        toTier,
        reason,
        patterns: patternsById.get(d.id) ?? d.patterns,
        sourceValue: truncate(d.sourceValue),
        targetValue: truncate(d.targetValue),
        bulkGroupId,
        authorUserId: userId,
      })),
    });
  }
  return { changed: changed.length, unchanged: defects.length - changed.length, from, bulkGroupId };
}

async function assertDecidable(tx: Tx, runId: string) {
  const run = await tx.run.findUniqueOrThrow({ where: { id: runId }, select: { status: true, statusReason: true, monitorId: true } });
  if (run.status === 'RUNNING') throw new ServiceError(409, 'RUN_IN_PROGRESS', 'Wait for the run to finish');
  return run;
}

/** `POST /api/runs/:id/decisions`. The signed-in user is the author; `defect:setTier` is checked by the route. */
export async function decideTiers(scope: RunScope, input: DecisionInput, by: AuditCtx): Promise<DecisionOutcome> {
  if (scope.deleted) throw new ServiceError(409, 'RUN_DELETED', 'This report is deleted; restore it first');
  return prisma.$transaction(async (tx) => {
    const run = await assertDecidable(tx, scope.runId);
    const { defects, pattern } = await selectDefects(tx, scope.runId, input);
    const outcome = await applyDecisions(tx, { runId: scope.runId, projectId: scope.projectId, monitorId: run.monitorId }, defects, input.toTier, input.reason, by);
    await recomputeEffective(tx, scope.runId, [...new Set(defects.map((d) => d.checkResultId))]);
    const checks = [...new Set(defects.map((d) => d.checkResult.checkName))];
    await audit(tx, {
      ...by,
      action: 'defect.tierSet',
      buId: scope.buId,
      target: { type: 'run', id: scope.runId, label: scope.projectName },
      details: {
        toTier: input.toTier,
        changed: outcome.changed,
        unchanged: outcome.unchanged,
        from: outcome.from,
        reason: input.reason,
        selection: 'samePatternOf' in input ? { samePatternOf: input.samePatternOf, pattern } : { defects: defects.length },
        checks: checks.slice(0, 20),
        bulkGroupId: outcome.bulkGroupId,
      },
    });
    return outcome;
  });
}

/**
 * Sets the given differences of one run to `toTier` inside `tx` and recomputes the run (FH §6.1: accepting a
 * flow triage item decides its order's value differences Expected). The caller audits its own action.
 */
export async function decideDefectsInTx(tx: Tx, runId: string, projectId: string, defectIds: readonly string[], toTier: RuleTier, reason: string, by: AuditCtx): Promise<DecisionOutcome> {
  const run = await assertDecidable(tx, runId);
  const defects = await tx.defect.findMany({ where: { id: { in: [...defectIds] }, checkResult: { runId } }, select: DEFECT_SELECT });
  const outcome = await applyDecisions(tx, { runId, projectId, monitorId: run.monitorId }, defects, toTier, reason, by);
  await recomputeEffective(tx, runId, [...new Set(defects.map((d) => d.checkResultId))]);
  return outcome;
}
