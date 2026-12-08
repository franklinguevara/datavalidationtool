/**
 * P2 §4: pure authorization decisions. No I/O: the caller resolves the scope from the database
 * (never from the client) and passes it in. Fully unit-tested in can.test.ts.
 */
import { permissionDef, type BuRole, type Permission } from './permissions';

export interface Actor {
  /** `null` for the system actor (scheduled jobs, P2 §4 rule 6). */
  user: { id: string; name: string; email: string; authType: 'ENTRA' | 'LOCAL' } | null;
  isSystemAdmin: boolean;
  /** buId → role (one role per BU, C5). */
  memberships: ReadonlyMap<string, BuRole>;
  /** buId → project IDs assigned to the user as Report Reader (C4). */
  readerProjectIds: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Resolved from the database by the caller. `archived` is the BU's archived flag.
 * `projectId` is set for anything inside a project (project, connection, run, check result, defect…).
 */
export type Scope = { buId?: undefined; projectId?: undefined } | { buId: string; archived?: boolean; projectId?: string };

export const SYSTEM_ACTOR: Actor = {
  user: null,
  isSystemAdmin: true,
  memberships: new Map(),
  readerProjectIds: new Map(),
};

function readerAssigned(actor: Actor, buId: string, projectId: string): boolean {
  return actor.readerProjectIds.get(buId)?.has(projectId) ?? false;
}

/**
 * Can the actor see the scope at all? Used to answer 404 instead of 403 (P2 §4 rule 3).
 * - Global scope: visible to everyone signed in (the permission decides).
 * - BU: System Admins see every BU (archived too); members see their non-archived BUs.
 * - Project: Readers see only assigned projects; other members see every project in their BU.
 */
export function canSee(actor: Actor, scope: Scope): boolean {
  if (scope.buId === undefined) return true;
  if (actor.isSystemAdmin) return true;
  if (scope.archived) return false;
  const role = actor.memberships.get(scope.buId);
  if (!role) return false;
  if (scope.projectId !== undefined && role === 'READER') return readerAssigned(actor, scope.buId, scope.projectId);
  return true;
}

export function can(actor: Actor, permission: Permission, scope: Scope): boolean {
  const def = permissionDef(permission);

  if (scope.buId === undefined) {
    // Global: only permissions that exist globally, and only System Admins hold them.
    if (def.scope !== 'global' && def.scope !== 'buOrGlobal') return false;
    return actor.isSystemAdmin && grantFor(def.grants.SYSTEM_ADMIN, actor);
  }

  if (def.scope === 'global') return false; // a global permission is never checked against a BU
  if (def.scope === 'project' && scope.projectId === undefined) {
    // Project permissions at BU level answer "may act on some project here" (lists, "New" buttons).
    return canAtBuLevel(actor, permission, scope.buId, scope.archived ?? false);
  }
  if (scope.archived && !def.archivedOk) return false;
  if (!canSee(actor, scope)) return false;

  if (actor.isSystemAdmin) return grantFor(def.grants.SYSTEM_ADMIN, actor);
  const role = actor.memberships.get(scope.buId);
  if (!role) return false;
  const grant = def.grants[role];
  if (grant === 'assigned') {
    return scope.projectId !== undefined ? readerAssigned(actor, scope.buId, scope.projectId) : false;
  }
  return grant === true;
}

function canAtBuLevel(actor: Actor, permission: Permission, buId: string, archived: boolean): boolean {
  const def = permissionDef(permission);
  if (archived && !def.archivedOk) return false;
  if (!canSee(actor, { buId, archived })) return false;
  if (actor.isSystemAdmin) return grantFor(def.grants.SYSTEM_ADMIN, actor);
  const role = actor.memberships.get(buId);
  if (!role) return false;
  const grant = def.grants[role];
  if (grant === 'assigned') return (actor.readerProjectIds.get(buId)?.size ?? 0) > 0;
  return grant === true;
}

function grantFor(grant: boolean | 'assigned' | 'breakGlass', actor: Actor): boolean {
  if (grant === 'breakGlass') return actor.user?.authType === 'LOCAL';
  return grant === true;
}

/** Effective role label in a BU (UI only; code must check permissions). */
export function roleIn(actor: Actor, buId: string): BuRole | null {
  return actor.memberships.get(buId) ?? null;
}
