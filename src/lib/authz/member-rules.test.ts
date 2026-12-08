import { describe, expect, it } from 'vitest';
import type { Actor } from './can';
import { checkAssignProjects, checkRemove, checkSetRole, grantableRoles, planOwnerTransfer } from './member-rules';
import type { BuRole } from './permissions';

const BU = 'bu-a';
const OTHER = 'bu-b';

function actorWith(role: BuRole | null, opts: { id?: string; sys?: boolean } = {}): Actor {
  return {
    user: { id: opts.id ?? `actor-${role ?? 'sys'}`, name: 'A', email: 'a@example.test', authType: 'ENTRA' },
    isSystemAdmin: opts.sys ?? false,
    memberships: new Map(role ? [[BU, role]] : []),
    readerProjectIds: new Map(),
  };
}
const SYS = actorWith(null, { sys: true });
const OWNER = actorWith('OWNER');
const ADMIN = actorWith('ADMIN');
const MAINTAINER = actorWith('MAINTAINER');
const READER = actorWith('READER');

const newcomer = { userId: 'new', role: null };
const code = (r: { ok: boolean; code?: string }) => (r.ok ? 'OK' : r.code);

describe('rule 1: who can grant which role', () => {
  it('lists grantable roles per actor', () => {
    expect(grantableRoles(SYS, BU)).toEqual(['ADMIN', 'MAINTAINER', 'READER']);
    expect(grantableRoles(OWNER, BU)).toEqual(['ADMIN', 'MAINTAINER', 'READER']);
    expect(grantableRoles(ADMIN, BU)).toEqual(['ADMIN', 'MAINTAINER', 'READER']);
    expect(grantableRoles(MAINTAINER, BU)).toEqual([]);
    expect(grantableRoles(READER, BU)).toEqual([]);
    expect(grantableRoles(OWNER, OTHER)).toEqual([]);
  });

  it('lets Owners and Admins add Admins, Maintainers and Readers', () => {
    for (const actor of [SYS, OWNER, ADMIN]) {
      expect(code(checkSetRole(actor, BU, newcomer, 'ADMIN'))).toBe('OK');
      expect(code(checkSetRole(actor, BU, newcomer, 'MAINTAINER'))).toBe('OK');
      expect(code(checkSetRole(actor, BU, newcomer, 'READER', ['p1']))).toBe('OK');
    }
  });

  it('refuses Maintainers, Readers and members of other BUs', () => {
    for (const actor of [MAINTAINER, READER]) expect(code(checkSetRole(actor, BU, newcomer, 'MAINTAINER'))).toBe('FORBIDDEN');
    expect(code(checkSetRole(OWNER, OTHER, newcomer, 'MAINTAINER'))).toBe('FORBIDDEN');
  });

  it('never grants OWNER through add or change role', () => {
    for (const actor of [SYS, OWNER, ADMIN]) {
      expect(code(checkSetRole(actor, BU, newcomer, 'OWNER'))).toBe('OWNER_TRANSFER_REQUIRED');
    }
  });
});

describe('rule 2: Owner protection', () => {
  const owner = { userId: 'the-owner', role: 'OWNER' as const };
  it('stops Owners/Admins from changing or removing the Owner', () => {
    expect(code(checkSetRole(ADMIN, BU, owner, 'ADMIN'))).toBe('OWNER_PROTECTED');
    expect(code(checkRemove(ADMIN, BU, owner))).toBe('OWNER_PROTECTED');
  });
  it('sends System Admins to the transfer (exactly one Owner)', () => {
    expect(code(checkSetRole(SYS, BU, owner, 'ADMIN'))).toBe('OWNER_TRANSFER_REQUIRED');
    expect(code(checkRemove(SYS, BU, owner))).toBe('OWNER_TRANSFER_REQUIRED');
  });
});

describe('rule 3: Owner transfer', () => {
  it('demotes the previous Owner to Admin by default, before setting the new Owner', () => {
    const r = planOwnerTransfer(SYS, BU, 'old', { userId: 'new', role: 'MAINTAINER' }, 'ADMIN');
    expect(r).toEqual({
      ok: true,
      ops: [
        { op: 'setRole', userId: 'old', role: 'ADMIN', clearProjects: false },
        { op: 'setRole', userId: 'new', role: 'OWNER', clearProjects: false },
      ],
    });
  });
  it('can remove the previous Owner, and clears Reader projects of the new Owner', () => {
    const r = planOwnerTransfer(SYS, BU, 'old', { userId: 'new', role: 'READER' }, 'REMOVE');
    expect(r).toEqual({
      ok: true,
      ops: [
        { op: 'remove', userId: 'old' },
        { op: 'setRole', userId: 'new', role: 'OWNER', clearProjects: true },
      ],
    });
  });
  it('assigns the first Owner of the migrated Default BU', () => {
    expect(planOwnerTransfer(SYS, BU, null, newcomer, 'ADMIN')).toEqual({
      ok: true,
      ops: [{ op: 'setRole', userId: 'new', role: 'OWNER', clearProjects: false }],
    });
  });
  it('is System Admin only and rejects a no-op', () => {
    expect(code(planOwnerTransfer(OWNER, BU, 'x', newcomer, 'ADMIN'))).toBe('FORBIDDEN');
    expect(code(planOwnerTransfer(ADMIN, BU, 'x', newcomer, 'ADMIN'))).toBe('FORBIDDEN');
    expect(code(planOwnerTransfer(SYS, BU, 'same', { userId: 'same', role: 'OWNER' }, 'ADMIN'))).toBe('NO_CHANGE');
  });
});

describe('rule 4: no self-changes', () => {
  it('refuses changing, removing or re-assigning yourself', () => {
    const me = actorWith('ADMIN', { id: 'me' });
    const self = { userId: 'me', role: 'ADMIN' as const };
    expect(code(checkSetRole(me, BU, self, 'MAINTAINER'))).toBe('SELF_CHANGE');
    expect(code(checkRemove(me, BU, self))).toBe('SELF_CHANGE');
    const meReader = { userId: 'me', role: 'READER' as const };
    expect(code(checkAssignProjects(me, BU, meReader, ['p1']))).toBe('SELF_CHANGE');
  });
});

describe('rule 5: one role per BU', () => {
  it('treats adding an existing member as a role change (member:updateRole)', () => {
    const existing = { userId: 'm', role: 'MAINTAINER' as const };
    expect(code(checkSetRole(ADMIN, BU, existing, 'READER', ['p1']))).toBe('OK');
    expect(code(checkSetRole(MAINTAINER, BU, existing, 'READER', ['p1']))).toBe('FORBIDDEN');
  });
});

describe('rule 6: Reader project assignments', () => {
  it('requires projects for Readers and refuses them for other roles', () => {
    expect(code(checkSetRole(ADMIN, BU, newcomer, 'READER'))).toBe('PROJECTS_REQUIRED');
    expect(code(checkSetRole(ADMIN, BU, newcomer, 'READER', []))).toBe('PROJECTS_REQUIRED');
    expect(code(checkSetRole(ADMIN, BU, newcomer, 'MAINTAINER', ['p1']))).toBe('PROJECTS_NOT_ALLOWED');
  });
  it('assigns projects only to Readers', () => {
    expect(code(checkAssignProjects(ADMIN, BU, { userId: 'r', role: 'READER' }, ['p1']))).toBe('OK');
    expect(code(checkAssignProjects(ADMIN, BU, { userId: 'r', role: 'READER' }, []))).toBe('PROJECTS_REQUIRED');
    expect(code(checkAssignProjects(ADMIN, BU, { userId: 'm', role: 'MAINTAINER' }, ['p1']))).toBe('NOT_A_READER');
    expect(code(checkAssignProjects(MAINTAINER, BU, { userId: 'r', role: 'READER' }, ['p1']))).toBe('FORBIDDEN');
  });
  it('refuses removing someone who is not a member', () => {
    expect(code(checkRemove(ADMIN, BU, newcomer))).toBe('NOT_A_MEMBER');
  });
});
