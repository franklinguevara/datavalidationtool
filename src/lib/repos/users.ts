import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { getDirectoryUser, type DirectoryUser } from '@/lib/directory/graph';
import { env } from '@/lib/env';
import { ServiceError } from '@/lib/projects/errors';
import type { PersonInput } from '@/lib/validation/members';
import { audit, type AuditCtx } from './audit';

type Tx = Prisma.TransactionClient;

/** A person resolved before the transaction (directory calls stay outside it). */
export type Person = { kind: 'directory'; dir: DirectoryUser } | { kind: 'user'; userId: string };

/**
 * Body person → directory user (must exist in Entra and be enabled: P2 §3.4 "disabled accounts
 * cannot be added") or an existing DVT Entra user. The client never supplies names or emails.
 */
export async function resolvePerson(input: PersonInput): Promise<Person> {
  if ('entraOid' in input) {
    const known = await prisma.user.findUnique({ where: { entraOid: input.entraOid }, select: { id: true, status: true } });
    const dir = await getDirectoryUser(input.entraOid);
    if (!dir) throw new ServiceError(404, 'NOT_IN_DIRECTORY', 'This person was not found in the Entra directory');
    if (!dir.enabled) throw new ServiceError(400, 'ACCOUNT_DISABLED', 'This Entra account is disabled and cannot be added');
    return known ? { kind: 'user', userId: known.id } : { kind: 'directory', dir };
  }
  const u = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, authType: true } });
  if (!u || u.authType !== 'ENTRA') throw new ServiceError(404, 'NOT_FOUND', 'User not found');
  return { kind: 'user', userId: u.id };
}

/**
 * The DVT user for a person, creating an INVITED Entra user (with its Microsoft account link, D-052)
 * on first add, and auditing `user.invited`.
 */
export async function personToUser(tx: Tx, person: Person, by: AuditCtx, buId: string | null): Promise<{ id: string; label: string }> {
  if (person.kind === 'user') {
    const u = await tx.user.findUniqueOrThrow({ where: { id: person.userId }, select: { id: true, name: true, email: true } });
    return { id: u.id, label: `${u.name} <${u.email}>` };
  }
  const d = person.dir;
  const existing = await tx.user.findUnique({ where: { entraOid: d.oid }, select: { id: true, name: true, email: true } });
  if (existing) return { id: existing.id, label: `${existing.name} <${existing.email}>` };
  const id = randomUUID();
  const emailTaken = d.email ? await tx.user.findUnique({ where: { email: d.email.toLowerCase() }, select: { id: true } }) : null;
  const email = d.email && !emailTaken ? d.email.toLowerCase() : `${d.oid}@entra.dvt.invalid`;
  await tx.user.create({
    data: {
      id,
      name: d.name,
      email,
      authType: 'ENTRA',
      entraOid: d.oid,
      entraTenantId: env().ENTRA_TENANT_ID ?? null,
      status: 'INVITED',
      jobTitle: d.jobTitle,
      department: d.department,
    },
  });
  await tx.account.create({ data: { id: randomUUID(), accountId: d.oid, providerId: 'microsoft', userId: id } });
  const label = `${d.name} <${email}>`;
  await audit(tx, { ...by, action: 'user.invited', buId, target: { type: 'user', id, label }, details: { entraOid: d.oid } });
  return { id, label };
}

// ── Admin → Users (P2 §8.3, `user:manageGlobal`) ───────────────────────────────

export async function listAllUsers() {
  const users = await prisma.user.findMany({
    orderBy: [{ status: 'asc' }, { name: 'asc' }],
    select: {
      id: true,
      name: true,
      email: true,
      authType: true,
      status: true,
      isSystemAdmin: true,
      jobTitle: true,
      department: true,
      lastSignInAt: true,
      memberships: { select: { role: true, bu: { select: { id: true, name: true, slug: true } } } },
    },
  });
  return users.map((u) => ({
    ...u,
    lastSignInAt: u.lastSignInAt?.toISOString() ?? null,
    memberships: u.memberships.map((m) => ({ role: m.role, buId: m.bu.id, buName: m.bu.name, buSlug: m.bu.slug })),
  }));
}

/** Deactivate (sessions end now) or reactivate a user. System Admins and the actor themselves are protected. */
export async function setUserStatus(userId: string, status: 'ACTIVE' | 'DISABLED', by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const u = await tx.user.findUnique({ where: { id: userId } });
    if (!u) throw new ServiceError(404, 'NOT_FOUND', 'User not found');
    guardSelfAndAdmins(u, by);
    const label = `${u.name} <${u.email}>`;
    if (status === 'DISABLED') {
      if (u.status === 'DISABLED') return;
      await tx.user.update({ where: { id: userId }, data: { status: 'DISABLED' } });
      await tx.session.deleteMany({ where: { userId } });
      await audit(tx, { ...by, action: 'user.disabled', target: { type: 'user', id: userId, label }, details: { before: u.status } });
    } else {
      if (u.status !== 'DISABLED') return;
      const next = u.lastSignInAt ? 'ACTIVE' : 'INVITED';
      await tx.user.update({ where: { id: userId }, data: { status: next } });
      await audit(tx, { ...by, action: 'user.reactivated', target: { type: 'user', id: userId, label }, details: { status: next } });
    }
  });
}

/** Delete a DVT user: memberships and assignments go with it; audit events keep the label (D-045). */
export async function deleteUser(userId: string, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const u = await tx.user.findUnique({ where: { id: userId }, include: { memberships: { select: { role: true, buId: true } } } });
    if (!u) throw new ServiceError(404, 'NOT_FOUND', 'User not found');
    guardSelfAndAdmins(u, by);
    const owned = u.memberships.filter((m) => m.role === 'OWNER');
    if (owned.length) throw new ServiceError(409, 'USER_IS_OWNER', 'This person owns a business unit; transfer ownership first');
    await tx.user.delete({ where: { id: userId } });
    await audit(tx, {
      ...by,
      action: 'user.deleted',
      target: { type: 'user', id: userId, label: `${u.name} <${u.email}>` },
      details: { memberships: u.memberships.length, authType: u.authType },
    });
  });
}

function guardSelfAndAdmins(u: { id: string; isSystemAdmin: boolean }, by: AuditCtx): void {
  const actorId = 'label' in by.actor ? by.actor.userId : by.actor.user?.id;
  if (actorId === u.id) throw new ServiceError(403, 'SELF_CHANGE', 'You cannot change your own account here');
  if (u.isSystemAdmin) throw new ServiceError(409, 'SYSTEM_ADMIN', 'System Admins are changed only through Admin → System admins');
}

// ── Admin → System admins (P2 §1.5) ────────────────────────────────────────────

export async function systemAdminSlots() {
  const admins = await prisma.user.findMany({
    where: { isSystemAdmin: true },
    select: { id: true, name: true, email: true, authType: true, status: true, lastSignInAt: true, username: true },
  });
  const slot = (t: 'LOCAL' | 'ENTRA') => {
    const a = admins.find((x) => x.authType === t);
    return a ? { ...a, lastSignInAt: a.lastSignInAt?.toISOString() ?? null } : null;
  };
  return { breakGlass: slot('LOCAL'), entra: slot('ENTRA') };
}

/** Transfer the Entra System Admin slot (break-glass only, `system:manageAdmins`): the old holder loses the flag. */
export async function transferEntraSystemAdmin(person: Person, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const current = await tx.user.findFirst({ where: { authType: 'ENTRA', isSystemAdmin: true }, select: { id: true, name: true, email: true } });
    const next = await personToUser(tx, person, by, null);
    if (current?.id === next.id) throw new ServiceError(400, 'NO_CHANGE', 'This person is already the Entra System Admin');
    const target = await tx.user.findUniqueOrThrow({ where: { id: next.id }, select: { status: true } });
    if (target.status === 'DISABLED') throw new ServiceError(400, 'ACCOUNT_DISABLED', 'This user is disabled');
    if (current) {
      // The actor is reloaded on every request, so the old holder loses admin rights immediately.
      await tx.user.update({ where: { id: current.id }, data: { isSystemAdmin: false } });
    }
    await tx.user.update({ where: { id: next.id }, data: { isSystemAdmin: true } });
    await audit(tx, {
      ...by,
      action: 'system.adminTransferred',
      severity: 'HIGH',
      target: { type: 'user', id: next.id, label: next.label },
      details: { previous: current ? { id: current.id, label: `${current.name} <${current.email}>` } : null },
    });
  });
}

const STATUS_ACTIONS = ['user.disabled', 'user.disabledByEntraSync', 'user.reactivated'];

/**
 * True when the user's latest status change was the Entra sync disabling them (not an admin), so
 * the account may come back automatically once Entra enables it again (P2 §3.4).
 */
export async function disabledByEntraSync(db: Pick<Tx, 'auditEvent'>, userId: string): Promise<boolean> {
  const last = await db.auditEvent.findFirst({
    where: { targetType: 'user', targetId: userId, action: { in: STATUS_ACTIONS } },
    orderBy: { occurredAt: 'desc' },
    select: { action: true },
  });
  return last?.action === 'user.disabledByEntraSync';
}
