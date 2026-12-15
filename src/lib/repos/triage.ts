import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { permissionDef, type BuRole } from '@/lib/authz/permissions';
import { prisma } from '@/lib/db';
import { problemSignature, statusOf, type Problem } from '@/lib/flows/engine';
import { ServiceError } from '@/lib/projects/errors';
import { boardQuerySchema, BULK_TRIAGE_MAX, OPEN_TRIAGE_STATUSES, type TriagePatch } from '@/lib/validation/flow';
import { audit, type AuditCtx } from './audit';
import { decideDefectsInTx } from './decisions';
import { boardWhere, instanceDefinition, orderDifferences, RESOLVABLE, type StoredProblem } from './flow-board';
import type { FlowInstanceScope, ProjectScope } from './scope';

/**
 * Flow triage (SPEC_FLOW_HEALTH §6.1, §8). Runs open triage items (`flow-persist`); people own, investigate,
 * resolve or accept them here. Every change is audited in its transaction (`triage.assigned`, `triage.updated`,
 * `triage.resolved`, `triage.accepted`); details carry statuses, counts and the reason, never data values or notes.
 *
 * - Owners are BU members whose role holds `triage:update` (checked against the permissions matrix, not role names).
 * - Resolved needs the order Healthy, Completed or Cancelled now: a run after the problem showed it fixed.
 * - Accepted (with a reason) is an analyst decision: the order's problems count as Expected from now on (the engine
 *   gets their signatures), its value differences become Expected decisions on the run (feeding rule suggestions,
 *   MR §8–9), and its status and tier are recomputed with a transition. A timeout is never accepted.
 * - Resolved and Accepted items reopen only when a later run finds the order in a triage status again.
 */

type Tx = Prisma.TransactionClient;
const OPEN = OPEN_TRIAGE_STATUSES as readonly string[];
const actorId = (by: AuditCtx) => ('label' in by.actor ? (by.actor.userId ?? null) : (by.actor.user?.id ?? null));

/** BU roles that may own triage items: those granted `triage:update` (P2 §1.3 matrix). */
function ownerRoles(): BuRole[] {
  const grants = permissionDef('triage:update').grants;
  return (['OWNER', 'ADMIN', 'MAINTAINER', 'READER'] as const).filter((r) => grants[r] === true);
}

/** People a triage item can be assigned to: members of the project's BU whose role has `triage:update`, invited or active (not disabled). */
export async function assignableOwners(buId: string) {
  const rows = await prisma.buMembership.findMany({
    where: { buId, role: { in: ownerRoles() }, user: { status: { not: 'DISABLED' } } },
    orderBy: { user: { name: 'asc' } },
    select: { user: { select: { id: true, name: true, email: true } } },
  });
  return rows.map((r) => r.user);
}

async function assertOwner(tx: Tx, buId: string, userId: string) {
  const ok = await tx.buMembership.count({ where: { buId, userId, role: { in: ownerRoles() }, user: { status: { not: 'DISABLED' } } } });
  if (!ok) throw new ServiceError(400, 'OWNER_NOT_ALLOWED', 'The owner must be a member of this business unit who can work on triage (not disabled)');
}

/** `PATCH /api/flow-instances/:id/triage`. The route has checked `triage:update` on the instance's project. */
export async function updateTriage(scope: FlowInstanceScope, patch: TriagePatch, by: AuditCtx, now: Date = new Date()) {
  return prisma.$transaction(async (tx) => {
    const inst = await tx.flowInstance.findUniqueOrThrow({ where: { id: scope.instanceId }, include: { triage: true, stages: { select: { state: true } } } });
    const t = inst.triage;
    if (!t) throw new ServiceError(409, 'NO_TRIAGE', 'This order has no triage item: one opens when a run finds it Broken or Diverged');
    const closed = !OPEN.includes(t.status);
    const target = { type: 'flowInstance', id: inst.id, label: `${scope.projectName} · ${inst.flowName} ${inst.flowKey}` };

    if (patch.ownerUserId) await assertOwner(tx, scope.buId, patch.ownerUserId);
    if (patch.status && patch.status !== t.status) {
      if (closed && OPEN.includes(patch.status)) throw new ServiceError(409, 'TRIAGE_CLOSED', 'This item is closed; it reopens when a run finds a new problem');
      if (patch.status === 'RESOLVED' && !(RESOLVABLE as readonly string[]).includes(inst.status)) {
        throw new ServiceError(409, 'NOT_RESOLVABLE', 'Resolve it after a run shows the order Healthy or Completed, or accept it with a reason');
      }
    }
    if (patch.status === 'ACCEPTED' && t.status === 'ACCEPTED') throw new ServiceError(409, 'ALREADY_ACCEPTED', 'This item is already accepted');

    const data: Prisma.FlowTriageUpdateInput = {};
    if (patch.ownerUserId !== undefined) data.ownerUserId = patch.ownerUserId;
    if (patch.causeCategory !== undefined) data.causeCategory = patch.causeCategory;
    if (patch.notes !== undefined) data.notes = patch.notes || null;
    const statusChanged = patch.status !== undefined && patch.status !== t.status;
    if (statusChanged) data.status = patch.status;
    const userId = actorId(by);
    const changes = {
      owner: patch.ownerUserId !== undefined && patch.ownerUserId !== t.ownerUserId,
      cause: patch.causeCategory !== undefined && patch.causeCategory !== t.causeCategory,
      notes: patch.notes !== undefined && (patch.notes || null) !== t.notes,
    };

    let accepted: { fromStatus: string; toStatus: string; fromTier: string; toTier: string; decisions: number; runId: string | null; problems: number } | null = null;
    if (statusChanged && patch.status === 'RESOLVED') {
      data.resolvedAt = now;
      data.resolvedByUserId = userId;
    }
    if (statusChanged && patch.status === 'ACCEPTED') {
      const reason = patch.reason!;
      data.resolvedAt = now;
      data.resolvedByUserId = userId;
      data.acceptedReason = reason;
      // Problems become Expected (never a timeout); the engine keeps them accepted on later runs.
      const problems = ((inst.problems as StoredProblem[] | null) ?? []).map((p) => (p.facet === 'timeout' ? p : { ...p, accepted: true }));
      const signatures = [...new Set([...((t.acceptedProblems as string[] | null) ?? []), ...problems.filter((p) => p.accepted).map((p) => problemSignature(p as unknown as Problem))])];
      data.acceptedProblems = signatures;
      const { def } = await instanceDefinition(tx, inst);
      const cancelEndings = new Set((def?.endings ?? []).filter((e) => e.kind === 'cancel').map((e) => e.name));
      const bothEnded = Boolean(inst.endingSource && inst.endingTarget) && !inst.stages.some((s) => s.state === 'PENDING');
      const next = statusOf({ problems: problems as unknown as Problem[], bothEnded, cancelled: Boolean(inst.endingSource && cancelEndings.has(inst.endingSource)), expected: inst.tier === 'EXPECTED' });
      await tx.flowInstance.update({ where: { id: inst.id }, data: { status: next.status, tier: next.tier, problems: problems as unknown as Prisma.InputJsonValue } });
      if (next.status !== inst.status || next.tier !== inst.tier) {
        await tx.flowTransition.create({ data: { instanceId: inst.id, runId: null, fromStatus: inst.status, toStatus: next.status, fromTier: inst.tier, toTier: next.tier, reason: `Accepted in triage: ${reason}`, at: now } });
      }
      // The order's value differences (latest run that compared it) become Expected analyst decisions.
      const diffs = await orderDifferences(tx, inst, def);
      const open = diffs.differences.filter((d) => d.status !== 'ACCEPTED' && (d.tier === 'REVIEW' || d.tier === 'EXTREME'));
      let decisions = 0;
      if (diffs.run && open.length) {
        const outcome = await decideDefectsInTx(tx, diffs.run.runId, scope.projectId, open.map((d) => d.id), 'EXPECTED', `Flow triage, order ${inst.flowKey}: ${reason}`, by);
        decisions = outcome.changed;
        if (decisions) {
          await audit(tx, {
            ...by,
            action: 'defect.tierSet',
            buId: scope.buId,
            target: { type: 'run', id: diffs.run.runId, label: scope.projectName },
            details: { toTier: 'EXPECTED', changed: outcome.changed, unchanged: outcome.unchanged, from: outcome.from, reason, selection: { flowTriage: inst.id }, bulkGroupId: outcome.bulkGroupId },
          });
        }
      }
      accepted = { fromStatus: inst.status, toStatus: next.status, fromTier: inst.tier, toTier: next.tier, decisions, runId: diffs.run?.runId ?? null, problems: signatures.length };
    }

    const updated = await tx.flowTriage.update({ where: { id: t.id }, data });
    const base = { owner: patch.ownerUserId !== undefined ? patch.ownerUserId : undefined, ...(changes.cause ? { cause: patch.causeCategory } : {}), ...(changes.notes ? { notesChanged: true } : {}) };
    if (accepted) {
      await audit(tx, { ...by, action: 'triage.accepted', buId: scope.buId, target, details: { fromStatus: t.status, reason: patch.reason, instance: accepted, ...base } });
    } else if (statusChanged && patch.status === 'RESOLVED') {
      await audit(tx, { ...by, action: 'triage.resolved', buId: scope.buId, target, details: { fromStatus: t.status, instanceStatus: inst.status, ...base } });
    } else if (changes.owner && !statusChanged && !changes.cause && !changes.notes) {
      await audit(tx, { ...by, action: 'triage.assigned', buId: scope.buId, target, details: { from: t.ownerUserId, to: patch.ownerUserId ?? null } });
    } else if (statusChanged || changes.owner || changes.cause || changes.notes) {
      await audit(tx, { ...by, action: 'triage.updated', buId: scope.buId, target, details: { ...(statusChanged ? { fromStatus: t.status, toStatus: patch.status } : {}), ...(changes.owner ? { ownerFrom: t.ownerUserId, ownerTo: patch.ownerUserId ?? null } : {}), ...base } });
    }
    return { status: updated.status, ownerUserId: updated.ownerUserId, causeCategory: updated.causeCategory, instance: accepted ? { status: accepted.toStatus, tier: accepted.toTier, decisions: accepted.decisions } : null };
  });
}

/**
 * `POST /api/flow-instances/bulk-triage`: the open triage items of the orders a board filter matches (by customer,
 * region, rule…), at most 1,000, one audit event. The caller confirmed `expected` items; a different count now
 * (the list moved) is refused so nobody bulk-assigns what they did not see.
 */
export async function bulkTriage(
  scope: ProjectScope,
  input: { filter: Record<string, unknown>; set: { ownerUserId?: string | null; status?: (typeof OPEN_TRIAGE_STATUSES)[number]; causeCategory?: string | null }; expected: number },
  timezone: string,
  by: AuditCtx,
  now: Date = new Date(),
) {
  const parsed = boardQuerySchema.safeParse(input.filter);
  if (!parsed.success) throw new ServiceError(400, 'BAD_FILTER', parsed.error.issues[0]?.message ?? 'Invalid filter');
  const q = parsed.data;
  const flows = await prisma.flowDefinition.findMany({ where: { projectId: scope.projectId }, orderBy: { name: 'asc' }, select: { name: true } });
  const flowName = flows.find((f) => f.name === q.flow)?.name ?? flows[0]?.name;
  if (!flowName) throw new ServiceError(409, 'NO_FLOWS', 'This project has no flows');
  return prisma.$transaction(async (tx) => {
    if (input.set.ownerUserId) await assertOwner(tx, scope.buId, input.set.ownerUserId);
    const where: Prisma.FlowTriageWhereInput = { status: { in: [...OPEN_TRIAGE_STATUSES] }, instance: boardWhere(scope.projectId, flowName, q, timezone, now) };
    const ids = (await tx.flowTriage.findMany({ where, select: { id: true }, take: BULK_TRIAGE_MAX + 1 })).map((r) => r.id);
    if (ids.length > BULK_TRIAGE_MAX) throw new ServiceError(400, 'TOO_MANY', `More than ${BULK_TRIAGE_MAX} items match; narrow the filter`);
    if (ids.length !== input.expected) throw new ServiceError(409, 'SELECTION_CHANGED', `${ids.length} items match now, not ${input.expected}; check the list and try again`);
    const data: Prisma.FlowTriageUpdateManyMutationInput = {};
    if (input.set.ownerUserId !== undefined) data.ownerUserId = input.set.ownerUserId;
    if (input.set.status) data.status = input.set.status;
    if (input.set.causeCategory !== undefined) data.causeCategory = input.set.causeCategory;
    const { count } = await tx.flowTriage.updateMany({ where: { id: { in: ids } }, data });
    const onlyOwner = Object.keys(input.set).length === 1 && input.set.ownerUserId !== undefined;
    await audit(tx, {
      ...by,
      action: onlyOwner ? 'triage.assigned' : 'triage.updated',
      buId: scope.buId,
      target: { type: 'project', id: scope.projectId, label: scope.projectName },
      details: { bulk: true, count, flow: flowName, set: input.set, filter: Object.fromEntries(Object.entries(q).filter(([k, v]) => k !== 'page' && v !== undefined && !(k === 'attrs' && !Object.keys(v as object).length))) },
    });
    return { updated: count };
  });
}

/** Open triage items of a project (the Triage tab count). */
export async function openTriageCount(projectId: string): Promise<number> {
  return prisma.flowTriage.count({ where: { status: { in: [...OPEN_TRIAGE_STATUSES] }, instance: { projectId } } });
}
