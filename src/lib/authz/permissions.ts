/**
 * P2 §1.2–1.3: permissions and the role → permission matrix, as data. Code checks permissions,
 * never role names; this file is the single source of truth (A10: roles are fixed in code).
 * Pure module: no I/O, safe to import from client components (UI visibility) and tests.
 */

export const BU_ROLES = ['OWNER', 'ADMIN', 'MAINTAINER', 'READER'] as const;
export type BuRole = (typeof BU_ROLES)[number];

/** Row keys of the matrix: the System Admin flag plus the four BU roles. */
export type MatrixRole = 'SYSTEM_ADMIN' | BuRole;
export const MATRIX_ROLES: readonly MatrixRole[] = ['SYSTEM_ADMIN', ...BU_ROLES];

/**
 * - `true` / `false`: granted or not.
 * - `'assigned'`: Report Reader, only for projects assigned to them (C4).
 * - `'breakGlass'`: System Admin, only the local break-glass account (P2 §1.3 `system:manageAdmins`).
 */
export type Grant = boolean | 'assigned' | 'breakGlass';

/**
 * What a permission is checked against:
 * - `global`: no BU (System Admin territory).
 * - `bu`: a business unit.
 * - `project`: a project inside a business unit (runs, defects, rules… resolve to their project).
 * - `buOrGlobal`: a BU, or the whole system for System Admins (audit log, directory search).
 */
export type ScopeKind = 'global' | 'bu' | 'project' | 'buOrGlobal';

interface PermissionDef {
  scope: ScopeKind;
  /** Allowed inside an archived (read-only) BU. */
  archivedOk?: boolean;
  grants: Record<MatrixRole, Grant>;
}

const SYS = (sys: Grant = true): Record<MatrixRole, Grant> => ({
  SYSTEM_ADMIN: sys,
  OWNER: false,
  ADMIN: false,
  MAINTAINER: false,
  READER: false,
});
const g = (owner: Grant, admin: Grant, maintainer: Grant, reader: Grant): Record<MatrixRole, Grant> => ({
  SYSTEM_ADMIN: true,
  OWNER: owner,
  ADMIN: admin,
  MAINTAINER: maintainer,
  READER: reader,
});

export const PERMISSIONS = {
  'system:manageAdmins': { scope: 'global', grants: SYS('breakGlass') },
  'bu:create': { scope: 'global', grants: SYS() },
  'bu:update': { scope: 'bu', archivedOk: true, grants: SYS() },
  'bu:delete': { scope: 'bu', archivedOk: true, grants: SYS() },
  'bu:assignOwner': { scope: 'bu', grants: SYS() },
  'bu:read': { scope: 'bu', archivedOk: true, grants: g(true, true, true, true) },
  'user:readDirectory': { scope: 'buOrGlobal', grants: g(true, true, false, false) },
  'user:manageGlobal': { scope: 'global', grants: SYS() },
  'member:read': { scope: 'bu', archivedOk: true, grants: g(true, true, false, false) },
  'member:add': { scope: 'bu', grants: g(true, true, false, false) },
  'member:updateRole': { scope: 'bu', grants: g(true, true, false, false) },
  'member:remove': { scope: 'bu', grants: g(true, true, false, false) },
  'member:assignProjects': { scope: 'bu', grants: g(true, true, false, false) },
  'project:read': { scope: 'project', archivedOk: true, grants: g(true, true, true, 'assigned') },
  'project:create': { scope: 'bu', grants: g(true, true, true, false) },
  'project:update': { scope: 'project', grants: g(true, true, true, false) },
  'project:delete': { scope: 'project', grants: g(true, true, true, false) },
  'project:move': { scope: 'project', archivedOk: true, grants: SYS() },
  'connection:readSummary': { scope: 'project', archivedOk: true, grants: g(true, true, true, 'assigned') },
  'connection:test': { scope: 'project', grants: g(true, true, true, false) },
  'report:read': { scope: 'project', archivedOk: true, grants: g(true, true, true, 'assigned') },
  'report:export': { scope: 'project', archivedOk: true, grants: g(true, true, true, 'assigned') },
  'report:run': { scope: 'project', grants: g(true, true, true, false) },
  'report:delete': { scope: 'project', grants: g(true, true, true, false) },
  'report:restore': { scope: 'project', archivedOk: true, grants: SYS() },
  'defect:comment': { scope: 'project', grants: g(true, true, true, 'assigned') },
  'defect:accept': { scope: 'project', grants: g(true, true, true, false) },
  // Rules demo (SPEC_MONITORS_AND_RULES §0.3): the rule set YAML is Maintainer and above; Report Readers
  // see tiers and rule names on differences only. Editing the rule set is `project:update`.
  'ruleSet:read': { scope: 'project', archivedOk: true, grants: g(true, true, true, false) },
  'report:signOff': { scope: 'project', grants: g(true, true, true, false) },
  // Monitors & rules (SPEC_MONITORS_AND_RULES §0.3). Readers see monitors of assigned projects, never SQL
  // (query sets) or rule YAML, and cannot run monitors or set tiers.
  'monitor:read': { scope: 'project', archivedOk: true, grants: g(true, true, true, 'assigned') },
  'monitor:create': { scope: 'project', grants: g(true, true, true, false) },
  'monitor:update': { scope: 'project', grants: g(true, true, true, false) },
  'monitor:delete': { scope: 'project', grants: g(true, true, true, false) },
  'monitor:run': { scope: 'project', grants: g(true, true, true, false) },
  'connection:create': { scope: 'project', grants: g(true, true, true, false) },
  'connection:update': { scope: 'project', grants: g(true, true, true, false) },
  'connection:delete': { scope: 'project', grants: g(true, true, true, false) },
  'querySet:read': { scope: 'project', archivedOk: true, grants: g(true, true, true, false) },
  'querySet:create': { scope: 'project', grants: g(true, true, true, false) },
  'querySet:update': { scope: 'project', grants: g(true, true, true, false) },
  'querySet:delete': { scope: 'project', grants: g(true, true, true, false) },
  'ruleSet:create': { scope: 'project', grants: g(true, true, true, false) },
  'ruleSet:update': { scope: 'project', grants: g(true, true, true, false) },
  'ruleSet:delete': { scope: 'project', grants: g(true, true, true, false) },
  'defect:setTier': { scope: 'project', grants: g(true, true, true, false) },
  'suggestion:review': { scope: 'project', grants: g(true, true, true, false) },
  'view:read': { scope: 'bu', archivedOk: true, grants: g(true, true, true, true) },
  'view:create': { scope: 'bu', grants: g(true, true, true, false) },
  'view:update': { scope: 'bu', grants: g(true, true, true, false) },
  'view:delete': { scope: 'bu', grants: g(true, true, true, false) },
  // Flow health (SPEC_FLOW_HEALTH §8). Readers see the board, order pages and readiness of assigned
  // projects; they cannot edit flows or triage.
  'flow:read': { scope: 'project', archivedOk: true, grants: g(true, true, true, 'assigned') },
  'flow:edit': { scope: 'project', grants: g(true, true, true, false) },
  'triage:update': { scope: 'project', grants: g(true, true, true, false) },
  'readiness:export': { scope: 'project', archivedOk: true, grants: g(true, true, true, 'assigned') },
  'project:changeType': { scope: 'project', grants: SYS() },
  'audit:read': { scope: 'buOrGlobal', archivedOk: true, grants: g(true, true, false, false) },
  'audit:export': { scope: 'buOrGlobal', archivedOk: true, grants: g(true, true, false, false) },
} as const satisfies Record<string, PermissionDef>;

export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_NAMES = Object.keys(PERMISSIONS) as Permission[];

export function permissionDef(p: Permission): PermissionDef {
  return PERMISSIONS[p];
}
