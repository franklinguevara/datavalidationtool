import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { can, type Actor } from '@/lib/authz/can';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { ServiceError } from '@/lib/projects/errors';
import { canonicalJson } from '@/lib/runs/effective-status';
import { checkStatusFromTiers, OPEN_DIFFERENCE_RUN_STATUSES, runStatusFromChecks, type TierCheckStatus } from '@/lib/runs/status';
import { currentTierCounts, readTierCounts } from '@/lib/runs/tier-counts';
import { COMMENT_EDIT_MINUTES } from '@/lib/validation/reports';
import { effectiveTier, type RuleTier } from '@/lib/rules/tiers';
import { audit, type AuditCtx } from './audit';
import { applyDecisions } from './decisions';
import type { CheckResultScope, CommentScope, RunScope } from './scope';

/** P2 §5.2–5.3: annotate (accept, comment, sign off) and delete run reports. Every change is audited in its transaction. */

type Tx = Prisma.TransactionClient;
type Selection = { defectIds: string[] } | { checkResultId: string; type: string };

const actorId = (by: AuditCtx) => ('label' in by.actor ? (by.actor.userId ?? null) : (by.actor.user?.id ?? null));
const MAX_RULES_PER_ACCEPT = 100;
const tierOrNull = (t: string | null): RuleTier | null => (t === null || t === 'MATCH' ? null : (t as RuleTier));

async function assertFinished(tx: Tx, runId: string) {
  const run = await tx.run.findUniqueOrThrow({ where: { id: runId }, select: { status: true, finishedAt: true } });
  if (run.status === 'RUNNING') throw new ServiceError(409, 'RUN_IN_PROGRESS', 'Wait for the run to finish');
}

/**
 * Statuses after tiers changed (Phase 2 acceptance now, analyst decisions in MR6): each touched check's
 * current tier counts (an accepted defect counts as Expected; D-105) and status, then the run's status
 * (A3, D-122). Raw statuses never change. A run that failed as a whole (a status reason) stays ERROR.
 */
export async function recomputeEffective(tx: Tx, runId: string, checkResultIds: readonly string[]): Promise<void> {
  for (const id of new Set(checkResultIds)) {
    const cr = await tx.checkResult.findUniqueOrThrow({ where: { id }, select: { rawStatus: true, tierCounts: true } });
    const defectsAccepted = await tx.defect.count({ where: { checkResultId: id, status: 'ACCEPTED' } });
    const stored = readTierCounts(cr.tierCounts);
    if (!stored || cr.rawStatus === 'ERROR') {
      await tx.checkResult.update({ where: { id }, data: { defectsAccepted } });
      continue;
    }
    const groups = await tx.defect.groupBy({ by: ['tier', 'rawTier', 'status'], where: { checkResultId: id }, _count: { _all: true } });
    const tierCounts = currentTierCounts(stored.raw, groups.map((g) => ({ tier: g.tier, rawTier: g.rawTier, status: g.status, n: g._count._all })));
    await tx.checkResult.update({
      where: { id },
      data: { defectsAccepted, status: checkStatusFromTiers(tierCounts), tierCounts: tierCounts as unknown as Prisma.InputJsonValue },
    });
  }
  const run = await tx.run.findUniqueOrThrow({ where: { id: runId }, select: { status: true, statusReason: true, results: { select: { status: true } } } });
  if (run.statusReason || run.status === 'ERROR') return;
  await tx.run.update({ where: { id: runId }, data: { status: runStatusFromChecks(run.results.map((r) => r.status as TierCheckStatus)) } });
}

const DEFECT_SELECT = {
  id: true,
  status: true,
  type: true,
  key: true,
  column: true,
  sourceValue: true,
  targetValue: true,
  tier: true,
  rawTier: true,
  patterns: true,
  checkResultId: true,
  checkResult: { select: { checkName: true } },
} as const;

/** The selected defects, all within this run (never trust IDs from the client to belong to it). */
async function selectDefects(tx: Tx, runId: string, sel: Selection) {
  if ('defectIds' in sel) {
    const ids = [...new Set(sel.defectIds)];
    const defects = await tx.defect.findMany({
      where: { id: { in: ids }, checkResult: { runId } },
      select: DEFECT_SELECT,
    });
    if (defects.length !== ids.length) throw new ServiceError(404, 'NOT_FOUND', 'Some defects are not part of this run');
    return { defects, byType: null };
  }
  const cr = await tx.checkResult.findFirst({ where: { id: sel.checkResultId, runId }, select: { id: true, checkName: true } });
  if (!cr) throw new ServiceError(404, 'NOT_FOUND', 'Check result not found');
  const defects = await tx.defect.findMany({
    where: { checkResultId: cr.id, type: sel.type },
    select: DEFECT_SELECT,
  });
  return { defects, byType: { checkName: cr.checkName, type: sel.type } };
}

export async function acceptDefects(
  scope: RunScope,
  sel: Selection,
  input: { reason: string; createRule: boolean; ruleExpiresAt?: Date | null },
  by: AuditCtx,
): Promise<{ accepted: number; rules: number }> {
  return prisma.$transaction(async (tx) => {
    await assertFinished(tx, scope.runId);
    const { defects, byType } = await selectDefects(tx, scope.runId, sel);
    const open = defects.filter((d) => d.status === 'OPEN');
    const userId = actorId(by);
    // MR §8 / §0.3: accepting is deciding Expected, so it records analyst decisions (D-132). A difference the
    // rules already made Expected changes no tier: it is only marked accepted.
    const monitorId = (await tx.run.findUniqueOrThrow({ where: { id: scope.runId }, select: { monitorId: true } })).monitorId;
    const decided = await applyDecisions(tx, { runId: scope.runId, projectId: scope.projectId, monitorId }, open, 'EXPECTED', input.reason, by);
    const stillOpen = open.filter((d) => effectiveTier({ tier: tierOrNull(d.tier), status: d.status }) === 'EXPECTED').map((d) => d.id);
    if (stillOpen.length) {
      await tx.defect.updateMany({
        where: { id: { in: stillOpen } },
        data: { status: 'ACCEPTED', acceptedById: userId, acceptedAt: new Date(), acceptanceReason: input.reason, acceptedByRuleId: null },
      });
    }
    // "Also accept in future runs" (A5): one rule for "all of this type", or one per distinct defect.
    let rules = 0;
    if (input.createRule) {
      const specs = byType
        ? [{ checkName: byType.checkName, defectType: byType.type, key: null, column: null }]
        : [...new Map(defects.map((d) => [`${d.checkResult.checkName}|${d.type}|${canonicalJson(d.key)}|${d.column}`, { checkName: d.checkResult.checkName, defectType: d.type, key: d.key, column: d.column }])).values()];
      if (specs.length > MAX_RULES_PER_ACCEPT) {
        throw new ServiceError(400, 'TOO_MANY_RULES', `At most ${MAX_RULES_PER_ACCEPT} rules at once; accept "all defects of this type" instead`);
      }
      for (const r of specs) {
        const rule = await tx.acceptanceRule.create({
          data: {
            projectId: scope.projectId,
            checkName: r.checkName,
            defectType: r.defectType,
            key: (r.key ?? undefined) as Prisma.InputJsonValue | undefined,
            column: r.column,
            reason: input.reason,
            expiresAt: input.ruleExpiresAt ?? null,
            createdById: userId ?? 'system',
          },
        });
        await audit(tx, {
          ...by,
          action: 'acceptanceRule.created',
          buId: scope.buId,
          target: { type: 'acceptanceRule', id: rule.id, label: `${scope.projectName} / ${r.checkName} / ${r.defectType}` },
          details: { key: r.key as Prisma.InputJsonValue, column: r.column, expiresAt: input.ruleExpiresAt?.toISOString() ?? null, fromRun: scope.runId },
        });
        rules++;
      }
    }
    await recomputeEffective(tx, scope.runId, defects.map((d) => d.checkResultId));
    await audit(tx, {
      ...by,
      action: 'defect.accepted',
      buId: scope.buId,
      target: { type: 'run', id: scope.runId, label: scope.projectName },
      details: { count: open.length, selection: byType ? { check: byType.checkName, type: byType.type } : { defects: open.length }, reason: input.reason, rulesCreated: rules, decisions: decided.changed, from: decided.from },
    });
    return { accepted: open.length, rules };
  });
}

export async function unacceptDefects(scope: RunScope, sel: Selection, by: AuditCtx): Promise<{ reopened: number }> {
  return prisma.$transaction(async (tx) => {
    await assertFinished(tx, scope.runId);
    const { defects, byType } = await selectDefects(tx, scope.runId, sel);
    const accepted = defects.filter((d) => d.status === 'ACCEPTED');
    // Reopening withdraws the acceptance: the difference goes back to the rules' tier (D-132). Its decision
    // stays in the history but is no longer in effect, so it stops counting towards suggestions.
    const byRaw = new Map<string, string[]>();
    for (const d of accepted) {
      const raw = d.rawTier ?? d.tier ?? '';
      (byRaw.get(raw) ?? byRaw.set(raw, []).get(raw)!).push(d.id);
    }
    for (const [raw, ids] of byRaw) {
      await tx.defect.updateMany({
        where: { id: { in: ids } },
        data: {
          status: 'OPEN',
          acceptedById: null,
          acceptedAt: null,
          acceptanceReason: null,
          acceptedByRuleId: null,
          rawTier: null,
          ...(raw ? { tier: raw as RuleTier } : {}),
        },
      });
    }
    await recomputeEffective(tx, scope.runId, defects.map((d) => d.checkResultId));
    await audit(tx, {
      ...by,
      action: 'defect.unaccepted',
      buId: scope.buId,
      target: { type: 'run', id: scope.runId, label: scope.projectName },
      details: { count: accepted.length, selection: byType ? { check: byType.checkName, type: byType.type } : { defects: accepted.length } },
    });
    return { reopened: accepted.length };
  });
}

// ── Acceptance rules ("Accepted differences") ─────────────────────────────────

export async function listRules(projectId: string) {
  const rules = await prisma.acceptanceRule.findMany({ where: { projectId }, orderBy: [{ checkName: 'asc' }, { createdAt: 'asc' }] });
  const names = new Map(
    (await prisma.user.findMany({ where: { id: { in: [...new Set(rules.map((r) => r.createdById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
  );
  const now = Date.now();
  return rules.map((r) => ({
    id: r.id,
    checkName: r.checkName,
    defectType: r.defectType,
    key: r.key,
    column: r.column,
    reason: r.reason,
    enabled: r.enabled,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    expired: r.expiresAt !== null && r.expiresAt.getTime() <= now,
    createdBy: names.get(r.createdById) ?? 'Deleted user',
    createdAt: r.createdAt.toISOString(),
  }));
}

type RuleTarget = { buId: string; projectId: string; projectName: string };
const ruleLabel = (s: RuleTarget, r: { checkName: string; defectType: string }) => `${s.projectName} / ${r.checkName} / ${r.defectType}`;

export async function createRule(
  scope: RuleTarget,
  input: { checkName: string; defectType: string; key?: Record<string, unknown> | null; column?: string | null; reason: string; expiresAt?: Date | null },
  by: AuditCtx,
) {
  return prisma.$transaction(async (tx) => {
    const rule = await tx.acceptanceRule.create({
      data: {
        projectId: scope.projectId,
        checkName: input.checkName,
        defectType: input.defectType,
        key: (input.key ?? undefined) as Prisma.InputJsonValue | undefined,
        column: input.column ?? null,
        reason: input.reason,
        expiresAt: input.expiresAt ?? null,
        createdById: actorId(by) ?? 'system',
      },
    });
    await audit(tx, { ...by, action: 'acceptanceRule.created', buId: scope.buId, target: { type: 'acceptanceRule', id: rule.id, label: ruleLabel(scope, rule) }, details: { column: rule.column, key: (input.key ?? null) as Prisma.InputJsonValue, expiresAt: rule.expiresAt?.toISOString() ?? null } });
    return { id: rule.id };
  });
}

export async function updateRule(scope: RuleTarget, ruleId: string, patch: { enabled?: boolean; reason?: string; expiresAt?: Date | null }, by: AuditCtx) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.acceptanceRule.findFirst({ where: { id: ruleId, projectId: scope.projectId } });
    if (!before) throw new ServiceError(404, 'NOT_FOUND', 'Rule not found');
    const after = await tx.acceptanceRule.update({
      where: { id: ruleId },
      data: {
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.reason !== undefined ? { reason: patch.reason } : {}),
        ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}),
      },
    });
    const changes: Record<string, unknown> = {};
    if (before.enabled !== after.enabled) changes.enabled = { before: before.enabled, after: after.enabled };
    if (before.reason !== after.reason) changes.reason = { before: before.reason, after: after.reason };
    if ((before.expiresAt?.getTime() ?? null) !== (after.expiresAt?.getTime() ?? null)) {
      changes.expiresAt = { before: before.expiresAt?.toISOString() ?? null, after: after.expiresAt?.toISOString() ?? null };
    }
    if (Object.keys(changes).length) {
      await audit(tx, { ...by, action: 'acceptanceRule.updated', buId: scope.buId, target: { type: 'acceptanceRule', id: ruleId, label: ruleLabel(scope, after) }, details: changes as Prisma.InputJsonValue });
    }
  });
}

/** Deleting a rule stops it for future runs; defects it already accepted stay accepted. */
export async function deleteRule(scope: RuleTarget, ruleId: string, by: AuditCtx) {
  await prisma.$transaction(async (tx) => {
    const rule = await tx.acceptanceRule.findFirst({ where: { id: ruleId, projectId: scope.projectId } });
    if (!rule) throw new ServiceError(404, 'NOT_FOUND', 'Rule not found');
    await tx.acceptanceRule.delete({ where: { id: ruleId } });
    await audit(tx, { ...by, action: 'acceptanceRule.deleted', buId: scope.buId, target: { type: 'acceptanceRule', id: ruleId, label: ruleLabel(scope, rule) }, details: { reason: rule.reason } });
  });
}

// ── Comments ─────────────────────────────────────────────────────────────────

export async function listComments(checkResultId: string, viewerId: string | null) {
  const comments = await prisma.defectComment.findMany({ where: { checkResultId }, orderBy: { createdAt: 'asc' } });
  const names = new Map(
    (await prisma.user.findMany({ where: { id: { in: [...new Set(comments.map((c) => c.authorId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
  );
  const editableUntil = (d: Date) => d.getTime() + COMMENT_EDIT_MINUTES * 60_000;
  return comments.map((c) => ({
    id: c.id,
    defectId: c.defectId,
    author: names.get(c.authorId) ?? 'Deleted user',
    authorId: c.authorId,
    body: c.deletedAt ? null : c.body,
    deleted: c.deletedAt !== null,
    createdAt: c.createdAt.toISOString(),
    editedAt: c.editedAt?.toISOString() ?? null,
    canEdit: !c.deletedAt && c.authorId === viewerId && Date.now() < editableUntil(c.createdAt),
  }));
}

export async function createComment(scope: CheckResultScope, body: string, defectId: string | null | undefined, by: AuditCtx) {
  const authorId = actorId(by);
  if (!authorId) throw new ServiceError(403, 'FORBIDDEN', 'Only people can comment');
  return prisma.$transaction(async (tx) => {
    if (defectId) {
      const d = await tx.defect.findFirst({ where: { id: defectId, checkResultId: scope.checkResultId }, select: { id: true } });
      if (!d) throw new ServiceError(404, 'NOT_FOUND', 'Defect not found in this check');
    }
    const c = await tx.defectComment.create({ data: { checkResultId: scope.checkResultId, defectId: defectId ?? null, authorId, body } });
    await audit(tx, {
      ...by,
      action: 'defect.commented',
      buId: scope.buId,
      target: { type: defectId ? 'defect' : 'checkResult', id: defectId ?? scope.checkResultId, label: `${scope.projectName} / ${scope.checkName}` },
      details: { commentId: c.id, runId: scope.runId, length: body.length },
    });
    return { id: c.id };
  });
}

/** Own comments only, within 15 minutes; afterwards immutable (P2 §5.2). */
function assertEditable(scope: CommentScope, by: AuditCtx) {
  if (scope.authorId !== actorId(by)) throw new ServiceError(403, 'NOT_AUTHOR', 'You can only change your own comments');
  if (Date.now() - scope.createdAt.getTime() > COMMENT_EDIT_MINUTES * 60_000) {
    throw new ServiceError(409, 'COMMENT_LOCKED', `Comments can be changed for ${COMMENT_EDIT_MINUTES} minutes after posting`);
  }
}

export async function editComment(scope: CommentScope, body: string, by: AuditCtx) {
  assertEditable(scope, by);
  await prisma.$transaction(async (tx) => {
    const before = await tx.defectComment.findUniqueOrThrow({ where: { id: scope.commentId }, select: { body: true } });
    await tx.defectComment.update({ where: { id: scope.commentId }, data: { body, editedAt: new Date() } });
    await audit(tx, { ...by, action: 'defect.commentEdited', buId: scope.buId, target: { type: 'comment', id: scope.commentId, label: `${scope.projectName} / ${scope.checkName}` }, details: { before: before.body, after: body } });
  });
}

export async function deleteComment(scope: CommentScope, by: AuditCtx) {
  assertEditable(scope, by);
  await prisma.$transaction(async (tx) => {
    await tx.defectComment.update({ where: { id: scope.commentId }, data: { deletedAt: new Date() } });
    await audit(tx, { ...by, action: 'defect.commentDeleted', buId: scope.buId, target: { type: 'comment', id: scope.commentId, label: `${scope.projectName} / ${scope.checkName}` } });
  });
}

// ── Sign-off ────────────────────────────────────────────────────────────────

/** One active sign-off per run; a run with open differences (FAILED, NEEDS_REVIEW) needs "I confirm the open defects are understood" (P2 §5.2). */
export async function signOffRun(scope: RunScope, note: string, confirmOpenDefects: boolean, by: AuditCtx) {
  const userId = actorId(by);
  if (!userId) throw new ServiceError(403, 'FORBIDDEN', 'Only people can sign off');
  await prisma.$transaction(async (tx) => {
    const run = await tx.run.findUniqueOrThrow({ where: { id: scope.runId }, select: { status: true, signOff: true } });
    if (run.status === 'RUNNING') throw new ServiceError(409, 'RUN_IN_PROGRESS', 'Wait for the run to finish');
    if (run.signOff && !run.signOff.revokedAt) throw new ServiceError(409, 'ALREADY_SIGNED_OFF', 'This run is already signed off');
    if (OPEN_DIFFERENCE_RUN_STATUSES.includes(run.status) && !confirmOpenDefects) throw new ServiceError(400, 'CONFIRM_REQUIRED', 'Confirm that the open defects are understood');
    const data = { signedById: userId, note, signedAt: new Date(), revokedAt: null, revokedById: null };
    await tx.runSignOff.upsert({ where: { runId: scope.runId }, update: data, create: { runId: scope.runId, ...data } });
    await audit(tx, { ...by, action: 'run.signedOff', buId: scope.buId, target: { type: 'run', id: scope.runId, label: scope.projectName }, details: { status: run.status, note } });
  });
}

/** Revoked by the signer, or by whoever manages the BU (Owner/Admin/System Admin: `member:updateRole`). */
export async function revokeSignOff(actor: Actor, scope: RunScope, by: AuditCtx) {
  await prisma.$transaction(async (tx) => {
    const s = await tx.runSignOff.findUnique({ where: { runId: scope.runId } });
    if (!s || s.revokedAt) throw new ServiceError(404, 'NOT_FOUND', 'This run is not signed off');
    if (s.signedById !== actorId(by) && !can(actor, 'member:updateRole', scope)) {
      throw new ServiceError(403, 'FORBIDDEN', 'Only the signer or a BU Owner/Admin can revoke this sign-off');
    }
    await tx.runSignOff.update({ where: { id: s.id }, data: { revokedAt: new Date(), revokedById: actorId(by) } });
    await audit(tx, { ...by, action: 'run.signOffRevoked', buId: scope.buId, target: { type: 'run', id: scope.runId, label: scope.projectName }, details: { signedById: s.signedById, signedAt: s.signedAt.toISOString() } });
  });
}

// ── Delete / restore / purge (P2 §5.3, A6) ─────────────────────────────────

export async function softDeleteRuns(scopes: readonly RunScope[], by: AuditCtx): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const running = await tx.run.findFirst({ where: { id: { in: scopes.map((s) => s.runId) }, status: 'RUNNING' }, select: { id: true } });
    if (running) throw new ServiceError(409, 'RUN_IN_PROGRESS', 'A run in progress cannot be deleted');
    const now = new Date();
    for (const s of scopes) {
      await tx.run.update({ where: { id: s.runId }, data: { deletedAt: now, deletedByUserId: actorId(by) } });
      await audit(tx, { ...by, action: 'report.deleted', buId: s.buId, target: { type: 'run', id: s.runId, label: s.projectName }, details: { bulk: scopes.length > 1 } });
    }
    return scopes.length;
  });
}

export const restoreDeadline = (deletedAt: Date) => new Date(deletedAt.getTime() + env().DVT_DELETED_REPORT_RETENTION_DAYS * 86_400_000);

export async function restoreRun(scope: RunScope, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const run = await tx.run.findUniqueOrThrow({ where: { id: scope.runId }, select: { deletedAt: true } });
    if (!run.deletedAt) throw new ServiceError(400, 'NOT_DELETED', 'This report is not deleted');
    if (restoreDeadline(run.deletedAt).getTime() <= Date.now()) throw new ServiceError(409, 'RETENTION_PASSED', 'This report can no longer be restored');
    await tx.run.update({ where: { id: scope.runId }, data: { deletedAt: null, deletedByUserId: null } });
    await audit(tx, { ...by, action: 'report.restored', buId: scope.buId, target: { type: 'run', id: scope.runId, label: scope.projectName }, details: { deletedAt: run.deletedAt.toISOString() } });
  });
}

/** Admin → Deleted reports: every soft-deleted run still restorable. */
export async function listDeletedRuns() {
  const runs = await prisma.run.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: 'desc' },
    select: { id: true, status: true, startedAt: true, deletedAt: true, deletedByUserId: true, project: { select: { id: true, name: true, bu: { select: { name: true, slug: true } } } } },
  });
  const names = new Map(
    (await prisma.user.findMany({ where: { id: { in: runs.map((r) => r.deletedByUserId).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
  );
  return runs.map((r) => ({
    id: r.id,
    status: r.status,
    startedAt: r.startedAt.toISOString(),
    deletedAt: r.deletedAt!.toISOString(),
    restorableUntil: restoreDeadline(r.deletedAt!).toISOString(),
    restorable: restoreDeadline(r.deletedAt!).getTime() > Date.now(),
    deletedBy: r.deletedByUserId ? (names.get(r.deletedByUserId) ?? 'Deleted user') : null,
    project: r.project,
  }));
}

/**
 * Monitor facts for the run report header (SPEC_MONITORS_AND_RULES §12.5): which monitor ran it, how many
 * freshness attempts it took, and the rule set version and classification pass. Null for unknown runs.
 */
export async function runMonitorFacts(runId: string) {
  const r = await prisma.run.findUnique({
    where: { id: runId },
    select: { freshnessAttempts: true, freshnessReadyAt: true, ruleSetVersion: true, classificationVersion: true, monitor: { select: { id: true, name: true } } },
  });
  return r ? { monitor: r.monitor, freshnessAttempts: r.freshnessAttempts, freshnessReadyAt: r.freshnessReadyAt, ruleSetVersion: r.ruleSetVersion, classificationVersion: r.classificationVersion } : null;
}
