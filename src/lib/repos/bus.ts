import 'server-only';
import type { Actor } from '@/lib/authz/can';
import type { BuRole } from '@/lib/authz/permissions';
import { prisma } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';
import { planOwnerTransfer } from '@/lib/authz/member-rules';
import { ServiceError } from '@/lib/projects/errors';
import { slugify } from '@/lib/validation/members';
import { audit, diff, type AuditCtx } from './audit';
import { personToUser, type Person } from './users';

export interface BuListItem {
  id: string;
  name: string;
  slug: string;
  archived: boolean;
  role: BuRole | null;
  hasOwner: boolean;
}

/**
 * BUs the actor may switch into (P2 §8.1): System Admins see every BU (archived ones flagged);
 * everyone else sees the non-archived BUs they belong to, with their role.
 */
export async function listBusForActor(actor: Actor): Promise<BuListItem[]> {
  const where = actor.isSystemAdmin ? {} : { id: { in: [...actor.memberships.keys()] }, archivedAt: null };
  const bus = await prisma.businessUnit.findMany({
    where,
    orderBy: { name: 'asc' },
    select: { id: true, name: true, slug: true, archivedAt: true, memberships: { where: { role: 'OWNER' }, select: { id: true } } },
  });
  return bus.map((b) => ({
    id: b.id,
    name: b.name,
    slug: b.slug,
    archived: b.archivedAt !== null,
    role: actor.memberships.get(b.id) ?? null,
    hasOwner: b.memberships.length > 0,
  }));
}

// ── Admin → Business units (P2 §2, §8.3; System Admin) ──────────────────────────


const isUnique = (e: unknown) => (e as { code?: string })?.code === 'P2002';

export async function listBusAdmin() {
  const bus = await prisma.businessUnit.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      archivedAt: true,
      _count: { select: { memberships: true, projects: true } },
      memberships: { where: { role: 'OWNER' }, select: { user: { select: { id: true, name: true, email: true } } } },
      projects: { select: { id: true, name: true }, orderBy: { name: 'asc' } },
    },
  });
  return bus.map((b) => ({
    id: b.id,
    name: b.name,
    slug: b.slug,
    description: b.description,
    archived: b.archivedAt !== null,
    members: b._count.memberships,
    projectCount: b._count.projects,
    projects: b.projects,
    owner: b.memberships[0]?.user ?? null,
  }));
}

async function uniqueSlug(tx: Prisma.TransactionClient, base: string): Promise<string> {
  for (let n = 1; n < 100; n++) {
    const candidate = n === 1 ? base : `${base.slice(0, 36)}-${n}`;
    if (!(await tx.businessUnit.findUnique({ where: { slug: candidate }, select: { id: true } }))) return candidate;
  }
  throw new ServiceError(409, 'SLUG_TAKEN', 'Choose another slug');
}

/** Create a BU with its Owner (rule 3: a BU is created with exactly one Owner). */
export async function createBu(input: { name: string; slug?: string; description?: string | null }, owner: Person, by: AuditCtx): Promise<{ id: string; slug: string }> {
  try {
    return await prisma.$transaction(async (tx) => {
      const slug = input.slug ?? (await uniqueSlug(tx, slugify(input.name)));
      const bu = await tx.businessUnit.create({ data: { name: input.name, slug, description: input.description || null } });
      const user = await personToUser(tx, owner, by, bu.id);
      const status = await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: { status: true } });
      if (status.status === 'DISABLED') throw new ServiceError(400, 'ACCOUNT_DISABLED', 'The chosen Owner is disabled in DVT');
      const actorId = 'label' in by.actor ? (by.actor.userId ?? null) : (by.actor.user?.id ?? null);
      await tx.buMembership.create({ data: { buId: bu.id, userId: user.id, role: 'OWNER', addedById: actorId } });
      await audit(tx, { ...by, action: 'bu.created', buId: bu.id, target: { type: 'bu', id: bu.id, label: bu.name }, details: { slug, owner: user.label } });
      return { id: bu.id, slug };
    });
  } catch (e) {
    if (isUnique(e)) throw new ServiceError(409, 'NAME_TAKEN', 'A business unit with this name or slug already exists');
    throw e;
  }
}

/** Rename/describe, archive (read-only, hidden from members) or unarchive. The slug never changes. */
export async function updateBu(buId: string, patch: { name?: string; description?: string | null; archived?: boolean }, by: AuditCtx): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      const before = await tx.businessUnit.findUnique({ where: { id: buId } });
      if (!before) throw new ServiceError(404, 'NOT_FOUND', 'Business unit not found');
      const after = await tx.businessUnit.update({
        where: { id: buId },
        data: {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.description !== undefined ? { description: patch.description || null } : {}),
          ...(patch.archived !== undefined ? { archivedAt: patch.archived ? (before.archivedAt ?? new Date()) : null } : {}),
        },
      });
      const target = { type: 'bu', id: buId, label: after.name };
      const fields = diff({ name: before.name, description: before.description }, { name: after.name, description: after.description });
      if (Object.keys(fields).length) await audit(tx, { ...by, action: 'bu.updated', buId, target, details: fields as Prisma.InputJsonValue });
      const wasArchived = before.archivedAt !== null;
      const isArchived = after.archivedAt !== null;
      if (!wasArchived && isArchived) await audit(tx, { ...by, action: 'bu.archived', buId, target, details: { archived: true } });
      if (wasArchived && !isArchived) await audit(tx, { ...by, action: 'bu.updated', buId, target, details: { archived: { before: true, after: false } } });
    });
  } catch (e) {
    if (isUnique(e)) throw new ServiceError(409, 'NAME_TAKEN', 'A business unit with this name already exists');
    throw e;
  }
}

/** Delete a BU (A7): blocked while it has projects; the error lists them so they can be moved or deleted. */
export async function deleteBu(buId: string, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const bu = await tx.businessUnit.findUnique({ where: { id: buId }, include: { projects: { select: { id: true, name: true } }, _count: { select: { memberships: true } } } });
    if (!bu) throw new ServiceError(404, 'NOT_FOUND', 'Business unit not found');
    if (bu.projects.length) {
      throw new ServiceError(409, 'BU_HAS_PROJECTS', 'Move or delete this business unit’s projects first, or archive it instead', { projects: bu.projects });
    }
    await tx.businessUnit.delete({ where: { id: buId } });
    await audit(tx, { ...by, action: 'bu.deleted', buId, target: { type: 'bu', id: buId, label: bu.name }, details: { slug: bu.slug, members: bu._count.memberships } });
  });
}

/** Transfer ownership (rule 3) in one transaction: previous Owner becomes Admin or is removed. */
export async function transferOwner(actor: Actor, buId: string, person: Person, previousOwner: 'ADMIN' | 'REMOVE', by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const newOwner = await personToUser(tx, person, by, buId);
    const status = await tx.user.findUniqueOrThrow({ where: { id: newOwner.id }, select: { status: true } });
    if (status.status === 'DISABLED') throw new ServiceError(400, 'ACCOUNT_DISABLED', 'The chosen Owner is disabled in DVT');
    const current = await tx.buMembership.findFirst({ where: { buId, role: 'OWNER' }, include: { user: { select: { name: true, email: true } } } });
    const existing = await tx.buMembership.findUnique({ where: { buId_userId: { buId, userId: newOwner.id } } });
    const plan = planOwnerTransfer(actor, buId, current?.userId ?? null, { userId: newOwner.id, role: existing?.role ?? null }, previousOwner);
    if (!plan.ok) throw new ServiceError(plan.status, plan.code, plan.message);
    const actorId = actor.user?.id ?? null;
    for (const op of plan.ops) {
      if (op.op === 'remove') {
        await tx.projectAccess.deleteMany({ where: { userId: op.userId, project: { buId } } });
        await tx.buMembership.delete({ where: { buId_userId: { buId, userId: op.userId } } });
      } else {
        await tx.buMembership.upsert({
          where: { buId_userId: { buId, userId: op.userId } },
          update: { role: op.role },
          create: { buId, userId: op.userId, role: op.role, addedById: actorId },
        });
        if (op.clearProjects) await tx.projectAccess.deleteMany({ where: { userId: op.userId, project: { buId } } });
      }
    }
    await audit(tx, {
      ...by,
      action: 'bu.ownerTransferred',
      buId,
      target: { type: 'bu', id: buId },
      details: { newOwner: newOwner.label, previousOwner: current ? `${current.user.name} <${current.user.email}>` : null, previousOwnerBecomes: current ? previousOwner : null },
    });
  });
}

/** Display name of a BU the caller already authorized (breadcrumbs, page titles). */
export async function buDisplayName(buId: string): Promise<string> {
  const b = await prisma.businessUnit.findUnique({ where: { id: buId }, select: { name: true } });
  return b?.name ?? '';
}
