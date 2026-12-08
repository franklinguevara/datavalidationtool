import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import type { Actor } from '@/lib/authz/can';
import { checkAssignProjects, checkRemove, checkSetRole, type RuleResult } from '@/lib/authz/member-rules';
import type { BuRole } from '@/lib/authz/permissions';
import { prisma } from '@/lib/db';
import { ServiceError } from '@/lib/projects/errors';
import { audit, type AuditCtx } from './audit';
import { personToUser, type Person } from './users';

type Tx = Prisma.TransactionClient;

/** P2 §1.4 rule result → error response. */
function enforce(r: RuleResult): void {
  if (!r.ok) throw new ServiceError(r.status, r.code, r.message);
}

export async function listMembers(buId: string) {
  const [members, projects] = await Promise.all([
    prisma.buMembership.findMany({
      where: { buId },
      orderBy: [{ role: 'asc' }, { user: { name: 'asc' } }],
      select: {
        id: true,
        role: true,
        addedById: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true, jobTitle: true, status: true, lastSignInAt: true, projectAccess: { where: { project: { buId } }, select: { projectId: true } } } },
      },
    }),
    prisma.project.findMany({ where: { buId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  const adders = await prisma.user.findMany({ where: { id: { in: members.map((m) => m.addedById).filter((x): x is string => Boolean(x)) } }, select: { id: true, name: true } });
  const adderName = new Map(adders.map((a) => [a.id, a.name]));
  return {
    members: members.map((m) => ({
      id: m.id,
      role: m.role,
      userId: m.user.id,
      name: m.user.name,
      email: m.user.email,
      jobTitle: m.user.jobTitle,
      status: m.user.status,
      lastSignInAt: m.user.lastSignInAt?.toISOString() ?? null,
      projectIds: m.user.projectAccess.map((a) => a.projectId),
      addedBy: m.addedById ? (adderName.get(m.addedById) ?? 'Deleted user') : null,
      addedAt: m.createdAt.toISOString(),
    })),
    projects,
  };
}

/** Project IDs must all belong to the BU (never trust the client's list). */
async function assertBuProjects(tx: Tx, buId: string, projectIds: readonly string[]): Promise<void> {
  if (!projectIds.length) return;
  const n = await tx.project.count({ where: { buId, id: { in: [...projectIds] } } });
  if (n !== new Set(projectIds).size) throw new ServiceError(400, 'UNKNOWN_PROJECT', 'One or more projects are not in this business unit');
}

async function setAssignments(tx: Tx, buId: string, userId: string, projectIds: readonly string[]): Promise<void> {
  await tx.projectAccess.deleteMany({ where: { userId, project: { buId } } });
  if (projectIds.length) await tx.projectAccess.createMany({ data: [...new Set(projectIds)].map((projectId) => ({ projectId, userId })) });
}

const actorUserId = (actor: Actor) => actor.user?.id ?? null;

/**
 * Add a person (rule 5: an existing member gets their role changed instead, if allowed).
 * Rules are checked against the membership row read inside the transaction.
 */
export async function addMember(actor: Actor, buId: string, person: Person, role: Exclude<BuRole, 'OWNER'>, projectIds: string[] | undefined, by: AuditCtx) {
  return prisma.$transaction(async (tx) => {
    const user = await personToUser(tx, person, by, buId);
    const existing = await tx.buMembership.findUnique({ where: { buId_userId: { buId, userId: user.id } } });
    enforce(checkSetRole(actor, buId, { userId: user.id, role: existing?.role ?? null }, role, projectIds));
    await assertBuProjects(tx, buId, projectIds ?? []);
    const status = await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: { status: true } });
    if (status.status === 'DISABLED') throw new ServiceError(400, 'ACCOUNT_DISABLED', 'This user is disabled in DVT; reactivate them first');
    const m = existing
      ? await tx.buMembership.update({ where: { id: existing.id }, data: { role } })
      : await tx.buMembership.create({ data: { buId, userId: user.id, role, addedById: actorUserId(actor) } });
    await setAssignments(tx, buId, user.id, role === 'READER' ? (projectIds ?? []) : []);
    const target = { type: 'member', id: m.id, label: user.label };
    if (existing) {
      await audit(tx, { ...by, action: 'member.roleChanged', buId, target, details: { role: { before: existing.role, after: role }, projectIds: role === 'READER' ? projectIds : undefined } });
    } else {
      await audit(tx, { ...by, action: 'member.added', buId, target, details: { role, projectIds: role === 'READER' ? projectIds : undefined } });
    }
    return { id: m.id, userId: user.id, created: !existing };
  });
}

/** Change a member's role and/or a Reader's project assignments. */
export async function updateMember(actor: Actor, buId: string, memberId: string, patch: { role?: Exclude<BuRole, 'OWNER'>; projectIds?: string[] }, by: AuditCtx) {
  await prisma.$transaction(async (tx) => {
    const m = await tx.buMembership.findFirst({ where: { id: memberId, buId }, include: { user: { select: { name: true, email: true } } } });
    if (!m) throw new ServiceError(404, 'NOT_FOUND', 'Member not found');
    const target = { type: 'member', id: m.id, label: `${m.user.name} <${m.user.email}>` };
    const before = (await tx.projectAccess.findMany({ where: { userId: m.userId, project: { buId } }, select: { projectId: true } })).map((a) => a.projectId);

    if (patch.role !== undefined && patch.role !== m.role) {
      const projectIds = patch.role === 'READER' ? patch.projectIds : undefined;
      enforce(checkSetRole(actor, buId, { userId: m.userId, role: m.role }, patch.role, projectIds));
      await assertBuProjects(tx, buId, projectIds ?? []);
      await tx.buMembership.update({ where: { id: m.id }, data: { role: patch.role } });
      // Rule 6: changing away from Reader clears assignments.
      await setAssignments(tx, buId, m.userId, patch.role === 'READER' ? (projectIds ?? []) : []);
      await audit(tx, { ...by, action: 'member.roleChanged', buId, target, details: { role: { before: m.role, after: patch.role }, ...(before.length || projectIds ? { projectIds: { before, after: projectIds ?? [] } } : {}) } });
      return;
    }
    if (patch.projectIds !== undefined) {
      enforce(checkAssignProjects(actor, buId, { userId: m.userId, role: m.role }, patch.projectIds));
      await assertBuProjects(tx, buId, patch.projectIds);
      const after = [...new Set(patch.projectIds)];
      if (after.length === before.length && after.every((p) => before.includes(p))) return;
      await setAssignments(tx, buId, m.userId, after);
      await audit(tx, { ...by, action: 'member.projectsAssigned', buId, target, details: { projectIds: { before, after } } });
    }
  });
}

export async function removeMember(actor: Actor, buId: string, memberId: string, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const m = await tx.buMembership.findFirst({ where: { id: memberId, buId }, include: { user: { select: { name: true, email: true } } } });
    if (!m) throw new ServiceError(404, 'NOT_FOUND', 'Member not found');
    enforce(checkRemove(actor, buId, { userId: m.userId, role: m.role }));
    await setAssignments(tx, buId, m.userId, []);
    await tx.buMembership.delete({ where: { id: m.id } });
    await audit(tx, { ...by, action: 'member.removed', buId, target: { type: 'member', id: m.id, label: `${m.user.name} <${m.user.email}>` }, details: { role: m.role } });
  });
}

/** Report Readers assigned to a project (project page "Readers" panel for Owners/Admins, P2 §8.2). */
export async function projectReaders(projectId: string) {
  const rows = await prisma.projectAccess.findMany({
    where: { projectId },
    select: { user: { select: { id: true, name: true, email: true, status: true } } },
    orderBy: { user: { name: 'asc' } },
  });
  return rows.map((r) => r.user);
}
