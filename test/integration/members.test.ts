import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirectoryUser } from '@/lib/directory/graph';

/** A fake Entra directory, shared by the Graph mock below and the tests. */
const directory = vi.hoisted(() => new Map<string, DirectoryUser>());
/** Oids this file created: the sync must not touch other test files' users (others look like failed lookups). */
const managed = vi.hoisted(() => new Set<string>());
vi.mock('@/lib/directory/graph', async (orig) => ({
  ...(await orig<typeof import('@/lib/directory/graph')>()),
  directoryConfigured: () => true,
  getDirectoryUser: async (oid: string) => directory.get(oid) ?? null,
  getDirectoryUsers: async (oids: string[]) => new Map(oids.filter((o) => managed.has(o)).map((o) => [o, directory.get(o) ?? null])),
  searchDirectory: async (q: string) => [...directory.values()].filter((u) => u.name.toLowerCase().includes(q.toLowerCase())),
}));

const { POST: createBuRoute } = await import('@/app/api/bus/route');
const { DELETE: deleteBuRoute, PATCH: patchBuRoute } = await import('@/app/api/bus/[id]/route');
const { POST: ownerRoute } = await import('@/app/api/bus/[id]/owner/route');
const { GET: listMembersRoute, POST: addMemberRoute } = await import('@/app/api/bus/[id]/members/route');
const { DELETE: removeMemberRoute, PATCH: patchMemberRoute } = await import('@/app/api/bus/[id]/members/[memberId]/route');
const { GET: projectsRoute } = await import('@/app/api/projects/route');
const { POST: moveRoute } = await import('@/app/api/projects/[id]/move/route');
const { DELETE: deleteUserRoute, PATCH: patchUserRoute } = await import('@/app/api/admin/users/[id]/route');
const { POST: transferAdminRoute } = await import('@/app/api/admin/system-admins/transfer/route');
const { GET: directoryRoute } = await import('@/app/api/directory/users/route');
const { prisma } = await import('@/lib/db');
const { syncEntraUsers } = await import('@/lib/jobs/entra-sync');
const { as, createUser, systemAdminId } = await import('./personas');

/** P2.6 checkpoint: member rules (P2 §1.4), BU lifecycle (P2 §2), admin users, System Admin transfer, Entra sync. */
const tag = randomUUID().slice(0, 8);
const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', url = 'http://dvt.test/api') =>
  new Request(url, { method, headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
const errorCode = async (r: Response) => ((await r.json()) as { error?: { code: string } }).error?.code;

function person(name: string, enabled = true): DirectoryUser {
  const oid = randomUUID();
  const u = { oid, name: `${name} ${tag}`, email: `${name.toLowerCase()}-${tag}@contoso.test`, jobTitle: 'Analyst', department: 'Finance', enabled };
  directory.set(oid, u);
  managed.add(oid);
  return u;
}

let sysadmin = '';
let buId = '';
let ownerId = '';
let adminId = '';
let maintainerId = '';
let projectA = '';
let projectB = '';
const otherBuIds: string[] = [];

async function memberId(userId: string, bu = buId) {
  return (await prisma.buMembership.findUniqueOrThrow({ where: { buId_userId: { buId: bu, userId } } })).id;
}
async function roleOf(userId: string, bu = buId) {
  return (await prisma.buMembership.findUnique({ where: { buId_userId: { buId: bu, userId } } }))?.role ?? null;
}

beforeAll(async () => {
  sysadmin = await systemAdminId();
  const owner = person('Olivia');
  const res = await createBuRoute(call(sysadmin, { name: `Members ${tag}`, description: 'P2.6 test', owner: { entraOid: owner.oid } }));
  expect(res.status, await res.clone().text()).toBe(201);
  ({ id: buId } = await res.json());
  ownerId = (await prisma.user.findUniqueOrThrow({ where: { entraOid: owner.oid } })).id;
  adminId = await createUser(`Members Admin ${tag}`);
  maintainerId = await createUser(`Members Maintainer ${tag}`);
  await prisma.buMembership.createMany({
    data: [
      { buId, userId: adminId, role: 'ADMIN' },
      { buId, userId: maintainerId, role: 'MAINTAINER' },
    ],
  });
  projectA = (await prisma.project.create({ data: { buId, name: `members-a-${tag}` } })).id;
  projectB = (await prisma.project.create({ data: { buId, name: `members-b-${tag}` } })).id;
});

afterAll(async () => {
  const bus = await prisma.businessUnit.findMany({ where: { OR: [{ id: { in: [buId, ...otherBuIds] } }, { name: { contains: tag } }] }, select: { id: true } });
  await prisma.project.deleteMany({ where: { buId: { in: bus.map((b) => b.id) } } });
  await prisma.businessUnit.deleteMany({ where: { id: { in: bus.map((b) => b.id) } } });
  await prisma.user.deleteMany({ where: { OR: [{ name: { contains: tag } }, { email: { contains: tag } }], isSystemAdmin: false } });
  await prisma.$disconnect();
});

describe('BU creation (P2 §2, rule 3)', () => {
  it('creates the Owner from the directory as an INVITED user with a Microsoft account link, and audits it', async () => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: ownerId }, include: { accounts: true } });
    expect(owner).toMatchObject({ status: 'INVITED', authType: 'ENTRA', jobTitle: 'Analyst', email: `olivia-${tag}@contoso.test` });
    expect(owner.accounts).toMatchObject([{ providerId: 'microsoft', accountId: owner.entraOid }]);
    expect(await roleOf(ownerId)).toBe('OWNER');
    const bu = await prisma.businessUnit.findUniqueOrThrow({ where: { id: buId } });
    expect(bu.slug).toBe(`members-${tag}`);
    const actions = (await prisma.auditEvent.findMany({ where: { buId }, orderBy: { occurredAt: 'asc' } })).map((e) => e.action);
    expect(actions).toEqual(['user.invited', 'bu.created']);
  });

  it('refuses a disabled Entra account, a duplicate name, and non-System-Admins', async () => {
    const disabled = person('Dora', false);
    const r1 = await createBuRoute(call(sysadmin, { name: `Members other ${tag}`, owner: { entraOid: disabled.oid } }));
    expect([r1.status, await errorCode(r1)]).toEqual([400, 'ACCOUNT_DISABLED']);
    const r2 = await createBuRoute(call(sysadmin, { name: `Members ${tag}`, owner: { userId: adminId } }));
    expect([r2.status, await errorCode(r2)]).toEqual([409, 'NAME_TAKEN']);
    expect((await createBuRoute(call(ownerId, { name: `Members x ${tag}`, owner: { userId: adminId } }))).status).toBe(403);
  });
});

describe('member rules (P2 §1.4)', () => {
  it('rule 1: Owners and Admins grant Admin/Maintainer/Reader; OWNER is never granted by add', async () => {
    const p = person('Paul');
    const res = await addMemberRoute(call(adminId, { entraOid: p.oid, role: 'ADMIN' }), ctx({ id: buId }));
    expect(res.status, await res.clone().text()).toBe(201);
    const ownerAttempt = await addMemberRoute(call(sysadmin, { entraOid: p.oid, role: 'OWNER' }), ctx({ id: buId }));
    expect(ownerAttempt.status).toBe(400);
    expect((await addMemberRoute(call(maintainerId, { entraOid: p.oid, role: 'READER', projectIds: [projectA] }), ctx({ id: buId }))).status).toBe(403);
  });

  it('rule 2: only a System Admin touches the Owner, and only by transfer', async () => {
    const m = await memberId(ownerId);
    const byAdmin = await patchMemberRoute(call(adminId, { role: 'ADMIN' }, 'PATCH'), ctx({ id: buId, memberId: m }));
    expect([byAdmin.status, await errorCode(byAdmin)]).toEqual([403, 'OWNER_PROTECTED']);
    const removeByAdmin = await removeMemberRoute(call(adminId, undefined, 'DELETE'), ctx({ id: buId, memberId: m }));
    expect([removeByAdmin.status, await errorCode(removeByAdmin)]).toEqual([403, 'OWNER_PROTECTED']);
    const bySys = await removeMemberRoute(call(sysadmin, undefined, 'DELETE'), ctx({ id: buId, memberId: m }));
    expect([bySys.status, await errorCode(bySys)]).toEqual([409, 'OWNER_TRANSFER_REQUIRED']);
    expect(await roleOf(ownerId)).toBe('OWNER');
  });

  it('rule 4: nobody changes or removes their own role', async () => {
    const m = await memberId(adminId);
    const r1 = await patchMemberRoute(call(adminId, { role: 'MAINTAINER' }, 'PATCH'), ctx({ id: buId, memberId: m }));
    expect([r1.status, await errorCode(r1)]).toEqual([403, 'SELF_CHANGE']);
    const r2 = await removeMemberRoute(call(adminId, undefined, 'DELETE'), ctx({ id: buId, memberId: m }));
    expect([r2.status, await errorCode(r2)]).toEqual([403, 'SELF_CHANGE']);
  });

  it('rule 5: adding an existing member changes their role (member.roleChanged)', async () => {
    const r = await addMemberRoute(call(ownerId, { userId: maintainerId, role: 'ADMIN' }), ctx({ id: buId }));
    expect(r.status).toBe(200);
    expect(await roleOf(maintainerId)).toBe('ADMIN');
    const e = await prisma.auditEvent.findFirstOrThrow({ where: { buId, action: 'member.roleChanged' }, orderBy: { occurredAt: 'desc' } });
    expect(e).toMatchObject({ actorUserId: ownerId, details: { role: { before: 'MAINTAINER', after: 'ADMIN' } } });
    await addMemberRoute(call(ownerId, { userId: maintainerId, role: 'MAINTAINER' }), ctx({ id: buId }));
  });

  it('rule 6: Readers need projects of this BU; leaving Reader clears assignments', async () => {
    const rita = person('Rita');
    const none = await addMemberRoute(call(adminId, { entraOid: rita.oid, role: 'READER' }), ctx({ id: buId }));
    expect([none.status, await errorCode(none)]).toEqual([400, 'PROJECTS_REQUIRED']);
    const other = await prisma.businessUnit.create({ data: { name: `Members foreign ${tag}`, slug: `members-foreign-${tag}` } });
    otherBuIds.push(other.id);
    const foreign = await prisma.project.create({ data: { buId: other.id, name: `foreign-${tag}` } });
    const bad = await addMemberRoute(call(adminId, { entraOid: rita.oid, role: 'READER', projectIds: [foreign.id] }), ctx({ id: buId }));
    expect([bad.status, await errorCode(bad)]).toEqual([400, 'UNKNOWN_PROJECT']);
    expect(await prisma.user.count({ where: { entraOid: rita.oid } })).toBe(0); // the rejected add rolled back the invite

    expect((await addMemberRoute(call(adminId, { entraOid: rita.oid, role: 'READER', projectIds: [projectA] }), ctx({ id: buId }))).status).toBe(201);
    const ritaId = (await prisma.user.findUniqueOrThrow({ where: { entraOid: rita.oid } })).id;
    const m = await memberId(ritaId);
    expect((await patchMemberRoute(call(adminId, { projectIds: [projectA, projectB] }, 'PATCH'), ctx({ id: buId, memberId: m }))).status).toBe(200);
    expect(await prisma.projectAccess.count({ where: { userId: ritaId } })).toBe(2);

    // A Reader sees only assigned projects in the list.
    const list = await (await projectsRoute(call(ritaId, undefined, 'GET', `http://dvt.test/api/projects?bu=members-${tag}`))).json();
    expect(list.projects.map((p: { id: string }) => p.id).sort()).toEqual([projectA, projectB].sort());

    const notReader = await patchMemberRoute(call(adminId, { projectIds: [projectA] }, 'PATCH'), ctx({ id: buId, memberId: await memberId(maintainerId) }));
    expect([notReader.status, await errorCode(notReader)]).toEqual([400, 'NOT_A_READER']);

    expect((await patchMemberRoute(call(adminId, { role: 'MAINTAINER' }, 'PATCH'), ctx({ id: buId, memberId: m }))).status).toBe(200);
    expect(await prisma.projectAccess.count({ where: { userId: ritaId } })).toBe(0);
  });

  it('lists members with assignments; removing a member is audited', async () => {
    const body = await (await listMembersRoute(call(adminId), ctx({ id: buId }))).json();
    expect(body.members.find((m: { userId: string }) => m.userId === ownerId)).toMatchObject({ role: 'OWNER', status: 'INVITED' });
    expect(body.projects).toHaveLength(2);
    const extra = await createUser(`Members Extra ${tag}`);
    await addMemberRoute(call(adminId, { userId: extra, role: 'MAINTAINER' }), ctx({ id: buId }));
    expect((await removeMemberRoute(call(adminId, undefined, 'DELETE'), ctx({ id: buId, memberId: await memberId(extra) }))).status).toBe(204);
    expect(await roleOf(extra)).toBeNull();
    expect(await prisma.auditEvent.count({ where: { buId, action: 'member.removed', actorUserId: adminId } })).toBe(1);
  });

  it('a member of another BU cannot be changed through this BU (404)', async () => {
    const other = otherBuIds[0];
    const stranger = await createUser(`Members Stranger ${tag}`);
    const m = await prisma.buMembership.create({ data: { buId: other, userId: stranger, role: 'MAINTAINER' } });
    const r = await removeMemberRoute(call(adminId, undefined, 'DELETE'), ctx({ id: buId, memberId: m.id }));
    expect(r.status).toBe(404);
    expect(await roleOf(stranger, other)).toBe('MAINTAINER');
  });
});

describe('ownership transfer (rule 3)', () => {
  it('previous Owner becomes Admin; a Reader who becomes Owner loses assignments; exactly one Owner', async () => {
    const nora = person('Nora');
    await addMemberRoute(call(adminId, { entraOid: nora.oid, role: 'READER', projectIds: [projectA] }), ctx({ id: buId }));
    const noraId = (await prisma.user.findUniqueOrThrow({ where: { entraOid: nora.oid } })).id;
    expect((await ownerRoute(call(adminId, { userId: noraId }), ctx({ id: buId }))).status).toBe(403);
    const r = await ownerRoute(call(sysadmin, { entraOid: nora.oid, previousOwner: 'ADMIN' }), ctx({ id: buId }));
    expect(r.status, await r.clone().text()).toBe(200);
    expect(await roleOf(noraId)).toBe('OWNER');
    expect(await roleOf(ownerId)).toBe('ADMIN');
    expect(await prisma.projectAccess.count({ where: { userId: noraId } })).toBe(0);
    expect(await prisma.buMembership.count({ where: { buId, role: 'OWNER' } })).toBe(1);

    const back = await ownerRoute(call(sysadmin, { userId: ownerId, previousOwner: 'REMOVE' }), ctx({ id: buId }));
    expect(back.status).toBe(200);
    expect(await roleOf(ownerId)).toBe('OWNER');
    expect(await roleOf(noraId)).toBeNull();
    const events = await prisma.auditEvent.findMany({ where: { buId, action: 'bu.ownerTransferred' } });
    expect(events).toHaveLength(2);
  });
});

describe('BU archive, move and delete (P2 §2, A7)', () => {
  it('archived BUs are hidden from members, read-only for System Admins', async () => {
    expect((await patchBuRoute(call(sysadmin, { archived: true }, 'PATCH'), ctx({ id: buId }))).status).toBe(200);
    expect((await listMembersRoute(call(adminId), ctx({ id: buId }))).status).toBe(404);
    expect((await listMembersRoute(call(sysadmin), ctx({ id: buId }))).status).toBe(200);
    expect((await addMemberRoute(call(sysadmin, { userId: maintainerId, role: 'ADMIN' }), ctx({ id: buId }))).status).toBe(403);
    expect((await patchBuRoute(call(sysadmin, { archived: false }, 'PATCH'), ctx({ id: buId }))).status).toBe(200);
    expect((await listMembersRoute(call(adminId), ctx({ id: buId }))).status).toBe(200);
  });

  it('delete is blocked while projects exist; moving removes Reader assignments and is audited with both BUs', async () => {
    const target = await prisma.businessUnit.create({ data: { name: `Members target ${tag}`, slug: `members-target-${tag}` } });
    otherBuIds.push(target.id);
    const blocked = await deleteBuRoute(call(sysadmin, undefined, 'DELETE'), ctx({ id: buId }));
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error.details.projects).toHaveLength(2);

    const reader = await createUser(`Members Reader ${tag}`);
    await addMemberRoute(call(adminId, { userId: reader, role: 'READER', projectIds: [projectA] }), ctx({ id: buId }));
    for (const id of [projectA, projectB]) {
      const r = await moveRoute(call(sysadmin, { buId: target.id }), ctx({ id }));
      expect(r.status, await r.clone().text()).toBe(200);
    }
    expect(await prisma.projectAccess.count({ where: { userId: reader } })).toBe(0);
    const moved = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'project.moved', targetId: projectA } });
    expect(moved).toMatchObject({ buId, details: { from: { buId }, to: { buId: target.id }, readersRemoved: 1 } });

    expect((await deleteBuRoute(call(sysadmin, undefined, 'DELETE'), ctx({ id: buId }))).status).toBe(204);
    expect(await prisma.buMembership.count({ where: { buId } })).toBe(0);
    expect(await prisma.auditEvent.count({ where: { buId, action: 'bu.deleted' } })).toBe(1);

    // Recreate the BU for the remaining tests.
    const res = await createBuRoute(call(sysadmin, { name: `Members again ${tag}`, owner: { userId: ownerId } }));
    ({ id: buId } = await res.json());
    await prisma.buMembership.createMany({ data: [{ buId, userId: adminId, role: 'ADMIN' }] });
  });
});

describe('Admin → Users and System admins (P2 §1.5, §8.3)', () => {
  it('deactivating ends sessions; reactivating restores; Owners cannot be deleted; deletion keeps audit labels', async () => {
    const u = await createUser(`Members Leaver ${tag}`);
    await prisma.session.create({ data: { id: randomUUID(), token: randomUUID(), userId: u, expiresAt: new Date(Date.now() + 3_600_000) } });
    expect((await patchUserRoute(call(sysadmin, { status: 'DISABLED' }, 'PATCH'), ctx({ id: u }))).status).toBe(200);
    expect(await prisma.session.count({ where: { userId: u } })).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u } })).status).toBe('DISABLED');
    expect((await patchUserRoute(call(sysadmin, { status: 'ACTIVE' }, 'PATCH'), ctx({ id: u }))).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u } })).status).toBe('INVITED'); // never signed in

    const owned = await deleteUserRoute(call(sysadmin, undefined, 'DELETE'), ctx({ id: ownerId }));
    expect([owned.status, await errorCode(owned)]).toEqual([409, 'USER_IS_OWNER']);
    const self = await deleteUserRoute(call(sysadmin, undefined, 'DELETE'), ctx({ id: sysadmin }));
    expect(self.status).toBe(403);
    expect((await deleteUserRoute(call(sysadmin, undefined, 'DELETE'), ctx({ id: u }))).status).toBe(204);
    const e = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'user.deleted', targetId: u } });
    expect(e.targetLabel).toContain(`Members Leaver ${tag}`);
  });

  it('only the break-glass admin transfers the Entra System Admin slot', async () => {
    const cio = person('Cora');
    expect((await transferAdminRoute(call(sysadmin, { entraOid: cio.oid }))).status).toBe(403);

    // A break-glass admin that finished setup (password changed, TOTP enrolled).
    const existing = await prisma.user.findFirst({ where: { authType: 'LOCAL' } });
    const local =
      existing ??
      (await prisma.user.create({
        data: { id: randomUUID(), name: 'breakglass', email: 'breakglass@breakglass.dvt.invalid', authType: 'LOCAL', status: 'ACTIVE', isSystemAdmin: true, username: 'breakglass', displayUsername: 'breakglass' },
      }));
    const saved = { mustChangePassword: local.mustChangePassword, twoFactorEnabled: local.twoFactorEnabled };
    await prisma.user.update({ where: { id: local.id }, data: { mustChangePassword: false, twoFactorEnabled: true } });
    try {
      const r = await transferAdminRoute(call(local.id, { entraOid: cio.oid }));
      expect(r.status, await r.clone().text()).toBe(200);
      const cioUser = await prisma.user.findUniqueOrThrow({ where: { entraOid: cio.oid } });
      expect(cioUser.isSystemAdmin).toBe(true);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: sysadmin } })).isSystemAdmin).toBe(false);
      expect(await prisma.user.count({ where: { authType: 'ENTRA', isSystemAdmin: true } })).toBe(1);
      const e = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'system.adminTransferred', targetId: cioUser.id } });
      expect(e.severity).toBe('HIGH');
    } finally {
      // Give the slot back to the shared test System Admin.
      await prisma.user.updateMany({ where: { authType: 'ENTRA', isSystemAdmin: true }, data: { isSystemAdmin: false } });
      await prisma.user.update({ where: { id: sysadmin }, data: { isSystemAdmin: true } });
      if (existing) await prisma.user.update({ where: { id: local.id }, data: saved });
      else await prisma.user.delete({ where: { id: local.id } });
    }
  });

  it('directory search needs user:readDirectory', async () => {
    person('Searchable');
    const ok = await directoryRoute(call(adminId, undefined, 'GET', 'http://dvt.test/api/directory/users?q=searchable'));
    expect((await ok.json()).users).toHaveLength(1);
    expect((await directoryRoute(call(maintainerId, undefined, 'GET', 'http://dvt.test/api/directory/users?q=searchable'))).status).toBe(403);
    expect((await directoryRoute(call(adminId, undefined, 'GET', 'http://dvt.test/api/directory/users?q=s'))).status).toBe(400);
  });
});

describe('daily Entra sync (P2 §3.4)', () => {
  let synced = '';
  let adminDisabled = '';
  let oid = '';
  let adminOid = '';

  beforeEach(async () => {
    if (synced) return;
    const s = person('Sync');
    oid = s.oid;
    synced = await createUser(`Sync target ${tag}`);
    await prisma.user.update({ where: { id: synced }, data: { entraOid: oid, lastSignInAt: new Date() } });
    await prisma.buMembership.create({ data: { buId, userId: synced, role: 'MAINTAINER' } });
    await prisma.session.create({ data: { id: randomUUID(), token: randomUUID(), userId: synced, expiresAt: new Date(Date.now() + 3_600_000) } });
    const a = person('AdminOff');
    adminOid = a.oid;
    adminDisabled = await createUser(`Sync admin-disabled ${tag}`);
    await prisma.user.update({ where: { id: adminDisabled }, data: { entraOid: adminOid } });
  });

  it('disables users disabled in Entra (sessions deleted, membership kept) and updates profiles', async () => {
    directory.set(oid, { ...directory.get(oid)!, enabled: false });
    await syncEntraUsers();
    const u = await prisma.user.findUniqueOrThrow({ where: { id: synced } });
    expect(u.status).toBe('DISABLED');
    expect(await prisma.session.count({ where: { userId: synced } })).toBe(0);
    expect(await roleOf(synced)).toBe('MAINTAINER');
    const e = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'user.disabledByEntraSync', targetId: synced } });
    expect(e).toMatchObject({ actorType: 'SYSTEM', details: { reason: 'disabled in Entra' } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: adminDisabled } })).name).toBe(`AdminOff ${tag}`); // profile synced
    const summary = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'directory.synced' }, orderBy: { occurredAt: 'desc' } });
    expect(summary.details).toMatchObject({ disabled: expect.any(Number) });
  });

  it('re-enables only users the sync disabled, never ones an admin disabled', async () => {
    const off = await patchUserRoute(call(sysadmin, { status: 'DISABLED' }, 'PATCH'), ctx({ id: adminDisabled }));
    expect(off.status, await off.clone().text()).toBe(200);
    directory.set(oid, { ...directory.get(oid)!, enabled: true });
    await syncEntraUsers();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: synced } })).status).toBe('ACTIVE');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: adminDisabled } })).status).toBe('DISABLED');
  });

  it('a user deleted from Entra (404) is disabled', async () => {
    directory.delete(oid);
    await syncEntraUsers();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: synced } })).status).toBe('DISABLED');
    const e = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'user.disabledByEntraSync', targetId: synced }, orderBy: { occurredAt: 'desc' } });
    expect(e.details).toMatchObject({ reason: 'not found in Entra' });
  });
});
