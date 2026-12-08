/**
 * P2 §1.4 member management rules as pure functions. The repository layer calls these inside the
 * transaction that changes memberships, with the current membership rows loaded from the database.
 */
import { can, type Actor } from './can';
import type { BuRole } from './permissions';

export type Denied = { ok: false; status: 400 | 403 | 409; code: string; message: string };
export type RuleResult = { ok: true } | Denied;

const OK: RuleResult = { ok: true };
const deny = (status: Denied['status'], code: string, message: string): Denied => ({ ok: false, status, code, message });

/** Roles the actor may grant in a BU with add / change role (rule 1). OWNER is only ever set by a transfer (rule 3). */
export function grantableRoles(actor: Actor, buId: string): BuRole[] {
  if (actor.isSystemAdmin) return ['ADMIN', 'MAINTAINER', 'READER'];
  const role = actor.memberships.get(buId);
  if (role === 'OWNER' || role === 'ADMIN') return ['ADMIN', 'MAINTAINER', 'READER'];
  return [];
}

export interface Target {
  userId: string;
  /** Current role in this BU, or null when the person is not a member yet. */
  role: BuRole | null;
}

function isSelf(actor: Actor, target: Target): boolean {
  return actor.user !== null && actor.user.id === target.userId;
}

function checkReaderProjects(role: BuRole, projectIds: readonly string[] | undefined): RuleResult {
  if (role === 'READER' && (!projectIds || projectIds.length === 0)) {
    return deny(400, 'PROJECTS_REQUIRED', 'Choose at least one project for a Report Reader');
  }
  if (role !== 'READER' && projectIds && projectIds.length > 0) {
    return deny(400, 'PROJECTS_NOT_ALLOWED', 'Only Report Readers are assigned to projects');
  }
  return OK;
}

/**
 * Add a person to a BU, or change their role (rule 5: adding an existing member changes their role).
 * `projectIds` is required for READER and must be empty otherwise (rule 6).
 */
export function checkSetRole(
  actor: Actor,
  buId: string,
  target: Target,
  newRole: BuRole,
  projectIds?: readonly string[],
): RuleResult {
  const permission = target.role === null ? 'member:add' : 'member:updateRole';
  if (!can(actor, permission, { buId })) return deny(403, 'FORBIDDEN', 'You cannot manage members of this business unit');
  if (isSelf(actor, target)) return deny(403, 'SELF_CHANGE', 'You cannot change your own role; ask another Owner or Admin');
  if (target.role === 'OWNER') return ownerProtected(actor);
  if (newRole === 'OWNER') {
    return deny(400, 'OWNER_TRANSFER_REQUIRED', 'The BU Owner is changed with "Transfer ownership" (System Admins only)');
  }
  if (!grantableRoles(actor, buId).includes(newRole)) return deny(403, 'ROLE_NOT_GRANTABLE', `You cannot grant the ${newRole} role`);
  return checkReaderProjects(newRole, projectIds);
}

export function checkRemove(actor: Actor, buId: string, target: Target): RuleResult {
  if (!can(actor, 'member:remove', { buId })) return deny(403, 'FORBIDDEN', 'You cannot manage members of this business unit');
  if (target.role === null) return deny(400, 'NOT_A_MEMBER', 'This person is not a member of the business unit');
  if (isSelf(actor, target)) return deny(403, 'SELF_CHANGE', 'You cannot remove yourself; ask another Owner or Admin');
  if (target.role === 'OWNER') return ownerProtected(actor);
  return OK;
}

export function checkAssignProjects(actor: Actor, buId: string, target: Target, projectIds: readonly string[]): RuleResult {
  if (!can(actor, 'member:assignProjects', { buId })) {
    return deny(403, 'FORBIDDEN', 'You cannot manage members of this business unit');
  }
  if (isSelf(actor, target)) return deny(403, 'SELF_CHANGE', 'You cannot change your own project assignments');
  if (target.role !== 'READER') return deny(400, 'NOT_A_READER', 'Only Report Readers are assigned to projects');
  return checkReaderProjects('READER', projectIds);
}

/** Rule 2: only a System Admin touches the Owner, and only by a transfer (rule 3 keeps exactly one Owner). */
function ownerProtected(actor: Actor): Denied {
  if (!actor.isSystemAdmin) return deny(403, 'OWNER_PROTECTED', 'Only a System Admin can change the BU Owner');
  return deny(409, 'OWNER_TRANSFER_REQUIRED', 'Use "Transfer ownership" to replace the BU Owner');
}

export type OwnerTransferOp =
  | { op: 'setRole'; userId: string; role: BuRole; clearProjects: boolean }
  | { op: 'remove'; userId: string };

/**
 * Rule 3: the new Owner is set and the previous Owner becomes a BU Admin (default) or is removed,
 * in one transaction. Ops are ordered so the "one Owner per BU" index is never violated midway.
 */
export function planOwnerTransfer(
  actor: Actor,
  buId: string,
  currentOwnerId: string | null,
  newOwner: Target,
  previousOwner: 'ADMIN' | 'REMOVE',
): { ok: true; ops: OwnerTransferOp[] } | Denied {
  if (!can(actor, 'bu:assignOwner', { buId })) return deny(403, 'FORBIDDEN', 'Only a System Admin can assign the BU Owner');
  if (currentOwnerId === newOwner.userId) return deny(400, 'NO_CHANGE', 'This person is already the Owner');
  const ops: OwnerTransferOp[] = [];
  if (currentOwnerId) {
    ops.push(previousOwner === 'ADMIN' ? { op: 'setRole', userId: currentOwnerId, role: 'ADMIN', clearProjects: false } : { op: 'remove', userId: currentOwnerId });
  }
  ops.push({ op: 'setRole', userId: newOwner.userId, role: 'OWNER', clearProjects: newOwner.role === 'READER' });
  return { ok: true, ops };
}
