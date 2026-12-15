import { describe, expect, it } from 'vitest';
import { can, canSee, SYSTEM_ACTOR, type Actor } from './can';
import { ForbiddenError, NotFoundError, requirePermission } from './errors';
import { MATRIX_ROLES, PERMISSION_NAMES, PERMISSIONS, type BuRole, type Permission } from './permissions';

/**
 * P2 §1.3, copied by hand from SPEC_PHASE2.md. Columns: System Admin, BU Owner, BU Admin,
 * Project Maintainer, Report Reader. Y = granted, - = not, a = assigned projects only,
 * b = break-glass System Admin only. Changing the matrix in permissions.ts without changing
 * this table fails the test (P2 §12 "a matrix change forces a test update").
 */
const SPEC_MATRIX: Record<Permission, string> = {
  'system:manageAdmins': 'b----',
  'bu:create': 'Y----',
  'bu:update': 'Y----',
  'bu:delete': 'Y----',
  'bu:assignOwner': 'Y----',
  'bu:read': 'YYYYY',
  'user:readDirectory': 'YYY--',
  'user:manageGlobal': 'Y----',
  'member:read': 'YYY--',
  'member:add': 'YYY--',
  'member:updateRole': 'YYY--',
  'member:remove': 'YYY--',
  'member:assignProjects': 'YYY--',
  'project:read': 'YYYYa',
  'project:create': 'YYYY-',
  'project:update': 'YYYY-',
  'project:delete': 'YYYY-',
  'project:move': 'Y----',
  'connection:readSummary': 'YYYYa',
  'connection:test': 'YYYY-',
  'report:read': 'YYYYa',
  'report:export': 'YYYYa',
  'report:run': 'YYYY-',
  'report:delete': 'YYYY-',
  'report:restore': 'Y----',
  'defect:comment': 'YYYYa',
  'defect:accept': 'YYYY-',
  'ruleSet:read': 'YYYY-',
  'report:signOff': 'YYYY-',
  'monitor:read': 'YYYYa',
  'monitor:create': 'YYYY-',
  'monitor:update': 'YYYY-',
  'monitor:delete': 'YYYY-',
  'monitor:run': 'YYYY-',
  'connection:create': 'YYYY-',
  'connection:update': 'YYYY-',
  'connection:delete': 'YYYY-',
  'querySet:read': 'YYYY-',
  'querySet:create': 'YYYY-',
  'querySet:update': 'YYYY-',
  'querySet:delete': 'YYYY-',
  'ruleSet:create': 'YYYY-',
  'ruleSet:update': 'YYYY-',
  'ruleSet:delete': 'YYYY-',
  'defect:setTier': 'YYYY-',
  'suggestion:review': 'YYYY-',
  'view:read': 'YYYYY',
  'view:create': 'YYYY-',
  'view:update': 'YYYY-',
  'view:delete': 'YYYY-',
  'audit:read': 'YYY--',
  'audit:export': 'YYY--',
  // Flow health (SPEC_FLOW_HEALTH §8): flow:read = monitor:read, flow:edit = ruleSet:*, triage:update =
  // defect:setTier, readiness:export = report:export; project type changes by a System Admin (§1).
  'flow:read': 'YYYYa',
  'flow:edit': 'YYYY-',
  'triage:update': 'YYYY-',
  'readiness:export': 'YYYYa',
  'project:changeType': 'Y----',
};

const BU_A = 'bu-a';
const BU_B = 'bu-b';
const ASSIGNED = 'project-assigned';
const UNASSIGNED = 'project-unassigned';
const OTHER_BU_PROJECT = 'project-in-b';

function member(role: BuRole, assigned: string[] = role === 'READER' ? [ASSIGNED] : []): Actor {
  return {
    user: { id: `u-${role}`, name: role, email: `${role}@example.test`, authType: 'ENTRA' },
    isSystemAdmin: false,
    memberships: new Map([[BU_A, role]]),
    readerProjectIds: new Map(assigned.length ? [[BU_A, new Set(assigned)]] : []),
  };
}

function sysAdmin(authType: 'ENTRA' | 'LOCAL'): Actor {
  return {
    user: { id: `sys-${authType}`, name: 'Admin', email: 'admin@example.test', authType },
    isSystemAdmin: true,
    memberships: new Map(),
    readerProjectIds: new Map(),
  };
}

const NOBODY: Actor = {
  user: { id: 'u-none', name: 'None', email: 'none@example.test', authType: 'ENTRA' },
  isSystemAdmin: false,
  memberships: new Map(),
  readerProjectIds: new Map(),
};

function scopesFor(p: Permission) {
  const kind = PERMISSIONS[p].scope;
  if (kind === 'global') return { own: {}, other: null, assigned: null, unassigned: null };
  if (kind === 'bu' || kind === 'buOrGlobal') return { own: { buId: BU_A }, other: { buId: BU_B }, assigned: null, unassigned: null };
  return {
    own: { buId: BU_A, projectId: UNASSIGNED },
    other: { buId: BU_B, projectId: OTHER_BU_PROJECT },
    assigned: { buId: BU_A, projectId: ASSIGNED },
    unassigned: { buId: BU_A, projectId: UNASSIGNED },
  };
}

describe('permission matrix data', () => {
  it('matches the spec matrix for every permission and role', () => {
    expect(new Set(PERMISSION_NAMES)).toEqual(new Set(Object.keys(SPEC_MATRIX)));
    for (const p of PERMISSION_NAMES) {
      const encoded = MATRIX_ROLES.map((r) => {
        const grant = PERMISSIONS[p].grants[r];
        return grant === true ? 'Y' : grant === false ? '-' : grant === 'assigned' ? 'a' : 'b';
      }).join('');
      expect(`${p}: ${encoded}`).toBe(`${p}: ${SPEC_MATRIX[p]}`);
    }
  });

  it('gives "assigned" only to Report Readers and only on project permissions', () => {
    for (const p of PERMISSION_NAMES) {
      for (const r of MATRIX_ROLES) {
        if (PERMISSIONS[p].grants[r] === 'assigned') {
          expect(r).toBe('READER');
          expect(PERMISSIONS[p].scope).toBe('project');
        }
      }
    }
  });
});

describe('can(): every permission × role × scope', () => {
  const roles: BuRole[] = ['OWNER', 'ADMIN', 'MAINTAINER', 'READER'];

  for (const p of PERMISSION_NAMES) {
    const spec = SPEC_MATRIX[p];
    const scopes = scopesFor(p);

    it(`${p}: System Admins`, () => {
      const scope = scopes.own;
      expect(can(sysAdmin('LOCAL'), p, scope)).toBe(spec[0] !== '-');
      expect(can(sysAdmin('ENTRA'), p, scope)).toBe(spec[0] === 'Y');
      if (scopes.other) expect(can(sysAdmin('ENTRA'), p, scopes.other)).toBe(spec[0] === 'Y');
    });

    roles.forEach((role, i) => {
      const grant = spec[i + 1];
      it(`${p}: ${role}`, () => {
        const actor = member(role);
        if (PERMISSIONS[p].scope === 'global') {
          expect(can(actor, p, {})).toBe(false);
          return;
        }
        if (scopes.assigned && scopes.unassigned) {
          expect(can(actor, p, scopes.assigned)).toBe(grant === 'Y' || grant === 'a');
          expect(can(actor, p, scopes.unassigned)).toBe(grant === 'Y');
        } else {
          expect(can(actor, p, scopes.own)).toBe(grant === 'Y');
        }
        // Never in another BU, never globally.
        expect(can(actor, p, scopes.other!)).toBe(false);
        expect(can(actor, p, {})).toBe(false);
      });
    });

    it(`${p}: user without memberships`, () => {
      for (const s of [scopes.own, scopes.other, scopes.assigned].filter(Boolean)) {
        expect(can(NOBODY, p, s!)).toBe(false);
      }
    });
  }
});

describe('canSee() and requirePermission()', () => {
  it('hides other BUs and unassigned projects (404), forbids visible actions (403)', () => {
    const reader = member('READER');
    expect(() => requirePermission(reader, 'report:read', { buId: BU_B, projectId: OTHER_BU_PROJECT })).toThrow(NotFoundError);
    expect(() => requirePermission(reader, 'report:read', { buId: BU_A, projectId: UNASSIGNED })).toThrow(NotFoundError);
    expect(() => requirePermission(reader, 'report:run', { buId: BU_A, projectId: ASSIGNED })).toThrow(ForbiddenError);
    expect(() => requirePermission(reader, 'report:read', { buId: BU_A, projectId: ASSIGNED })).not.toThrow();

    const maintainer = member('MAINTAINER');
    expect(() => requirePermission(maintainer, 'member:read', { buId: BU_A })).toThrow(ForbiddenError);
    expect(() => requirePermission(maintainer, 'project:read', { buId: BU_B, projectId: 'x' })).toThrow(NotFoundError);
    expect(() => requirePermission(NOBODY, 'bu:create', {})).toThrow(ForbiddenError);
  });

  it('hides archived BUs from members but not from System Admins, and makes them read-only', () => {
    const owner = member('OWNER');
    const archived = { buId: BU_A, archived: true };
    expect(canSee(owner, archived)).toBe(false);
    expect(can(owner, 'bu:read', archived)).toBe(false);
    const admin = sysAdmin('ENTRA');
    expect(canSee(admin, archived)).toBe(true);
    expect(can(admin, 'report:read', { ...archived, projectId: 'p' })).toBe(true);
    expect(can(admin, 'report:run', { ...archived, projectId: 'p' })).toBe(false);
    expect(can(admin, 'project:create', archived)).toBe(false);
    expect(can(admin, 'bu:update', archived)).toBe(true);
    expect(can(admin, 'project:move', { ...archived, projectId: 'p' })).toBe(true);
  });

  it('answers project permissions at BU level for lists and "New" buttons', () => {
    expect(can(member('READER'), 'project:read', { buId: BU_A })).toBe(true);
    expect(can(member('READER', []), 'project:read', { buId: BU_A })).toBe(false);
    expect(can(member('READER'), 'report:run', { buId: BU_A })).toBe(false);
    expect(can(member('MAINTAINER'), 'report:run', { buId: BU_A })).toBe(true);
    expect(can(member('MAINTAINER'), 'report:run', { buId: BU_B })).toBe(false);
  });

  it('lets the system actor run scheduled work but not manage admins', () => {
    expect(can(SYSTEM_ACTOR, 'report:run', { buId: BU_A, projectId: 'p' })).toBe(true);
    expect(can(SYSTEM_ACTOR, 'system:manageAdmins', {})).toBe(false);
  });

  it('never grants a global permission against a BU scope', () => {
    expect(can(sysAdmin('ENTRA'), 'bu:create', { buId: BU_A })).toBe(false);
    expect(can(sysAdmin('ENTRA'), 'user:manageGlobal', { buId: BU_A })).toBe(false);
  });

  it('lets only System Admins use "buOrGlobal" permissions without a BU', () => {
    expect(can(sysAdmin('ENTRA'), 'audit:read', {})).toBe(true);
    expect(can(member('OWNER'), 'audit:read', {})).toBe(false);
    expect(can(member('OWNER'), 'audit:read', { buId: BU_A })).toBe(true);
    expect(can(member('OWNER'), 'user:readDirectory', {})).toBe(false);
  });
});
