import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/directory/graph', async (orig) => ({
  ...(await orig<typeof import('@/lib/directory/graph')>()),
  directoryConfigured: () => true,
  searchDirectory: async () => [],
}));

const { GET: directoryRoute } = await import('@/app/api/directory/users/route');
const { GET: jsonRoute } = await import('@/app/api/runs/[runId]/report.json/route');
const { GET: csvRoute } = await import('@/app/api/runs/[runId]/defects.csv/route');
const { prisma } = await import('@/lib/db');
const { stopBoss } = await import('@/lib/jobs/boss');
const { as, createUser } = await import('./personas');

/** P2 §10 rate limits through the real routes: directory search 30/min/user, exports 10/min/user. */
const tag = randomUUID().slice(0, 8);
let buId = '';
let owner = '';
let other = '';
let runId = '';
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Limits ${tag}`, slug: `limits-${tag}` } })).id;
  owner = await createUser(`Limits Owner ${tag}`);
  other = await createUser(`Limits Admin ${tag}`);
  await prisma.buMembership.createMany({ data: [{ buId, userId: owner, role: 'OWNER' }, { buId, userId: other, role: 'ADMIN' }] });
  const project = await prisma.project.create({ data: { buId, name: `limits-${tag}` } });
  runId = (await prisma.run.create({ data: { projectId: project.id, trigger: 'MANUAL', status: 'PASSED', rawStatus: 'PASSED', snapshot: {}, startedAt: new Date(), finishedAt: new Date() } })).id;
});

afterAll(async () => {
  await prisma.project.deleteMany({ where: { buId } });
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('rate limits (P2 §10)', () => {
  it('directory search: 30 per minute per user, then 429 with Retry-After', async () => {
    const search = (u: string) => directoryRoute(new Request('http://dvt.test/api/directory/users?q=ann', { headers: as(u) }));
    for (let i = 0; i < 30; i++) expect((await search(owner)).status).toBe(200);
    const res = await search(owner);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await res.json()).error.code).toBe('RATE_LIMITED');
    expect((await search(other)).status).toBe(200);
  });

  it('exports: 10 per minute per user across export kinds; refused exports are not audited', async () => {
    const before = await prisma.auditEvent.count({ where: { action: 'report.exported', actorUserId: owner } });
    for (let i = 0; i < 5; i++) {
      expect((await jsonRoute(new Request('http://dvt.test/api', { headers: as(owner) }), ctx(runId))).status).toBe(200);
      expect((await csvRoute(new Request('http://dvt.test/api', { headers: as(owner) }), ctx(runId))).status).toBe(200);
    }
    expect((await csvRoute(new Request('http://dvt.test/api', { headers: as(owner) }), ctx(runId))).status).toBe(429);
    expect(await prisma.auditEvent.count({ where: { action: 'report.exported', actorUserId: owner } })).toBe(before + 10);
    expect((await csvRoute(new Request('http://dvt.test/api', { headers: as(other) }), ctx(runId))).status).toBe(200);
  });
});
