import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { createRun } from '@/lib/runs/create-run';
import { executeRun } from '@/lib/runs/execute-run';
import { acquireSlot, SlotTimeoutError, slotUsage, withSlot } from '@/lib/runs/connection-slots';
import { FIXTURES, readFixture, root } from './helpers';
import { as, createUser } from './personas';

/** MR2 (SPEC_MONITORS_AND_RULES §3, D-117): at most N queries at once per connection, FIFO, crash-safe. */
const tag = randomUUID().slice(0, 8);
const FAST = { pollMinMs: 20, pollMaxMs: 60 };
let buId = '';
let projectId = '';
const users: string[] = [];

async function connection(limit: number): Promise<string> {
  const c = await prisma.connection.create({
    data: { projectId, role: 'SOURCE', label: `c${limit}-${randomUUID().slice(0, 4)}`, engine: 'POSTGRES', database: 'x', username: 'x', maxConcurrentQueries: limit },
  });
  return c.id;
}
/** A fresh project per connection so @@unique([projectId, role]) never collides. */
async function freshConnection(limit: number): Promise<string> {
  projectId = (await prisma.project.create({ data: { buId, name: `slots-${tag}-${randomUUID().slice(0, 6)}`, cronExpressions: [] } })).id;
  return connection(limit);
}

/** Highest number of [start, end) spans open at the same time. */
function peak(spans: [number, number][]): number {
  const ev = spans.flatMap(([s, e]) => [[s, 1] as const, [e, -1] as const]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let open = 0;
  let max = 0;
  for (const [, d] of ev) max = Math.max(max, (open += d));
  return max;
}

async function hold(connectionId: string, ms: number, label = 'holder', timing = FAST): Promise<[number, number]> {
  return withSlot(connectionId, { label }, async () => {
    const s = Date.now();
    await sleep(ms);
    return [s, Date.now()] as [number, number];
  }, timing);
}

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Slots ${tag}`, slug: `slots-${tag}` } })).id;
});

afterAll(async () => {
  await prisma.project.deleteMany({ where: { buId } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await stopBoss();
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await prisma.$disconnect();
});

describe('connection slots', () => {
  it('limit 1: queries never overlap', async () => {
    const id = await freshConnection(1);
    const spans = await Promise.all(Array.from({ length: 4 }, () => hold(id, 120)));
    expect(peak(spans)).toBe(1);
    expect((await slotUsage(id)).inUse).toEqual([]);
  });

  it('limit 3: six queries run three at a time', async () => {
    const id = await freshConnection(3);
    const spans = await Promise.all(Array.from({ length: 6 }, () => hold(id, 250)));
    expect(peak(spans)).toBe(3);
  });

  it('DVT_MAX_CONNECTION_CONCURRENCY (default 3) caps a higher connection setting', async () => {
    const id = await freshConnection(5);
    const spans = await Promise.all(Array.from({ length: 6 }, () => hold(id, 250)));
    expect(peak(spans)).toBe(3);
  });

  it('waiters are served in request order (FIFO)', async () => {
    const id = await freshConnection(1);
    const first = await acquireSlot(id, { label: 'first' }, FAST);
    const order: string[] = [];
    const waiters = ['b', 'c', 'd'].map(async (name, i) => {
      await sleep(i * 40); // request in this order
      await withSlot(id, { label: name }, async () => {
        order.push(name);
        await sleep(30);
      }, FAST);
    });
    await sleep(200);
    await first.release();
    await Promise.all(waiters);
    expect(order).toEqual(['b', 'c', 'd']);
  });

  it('times out with "connection busy: N of N slots in use by …" and leaves no waiter behind', async () => {
    const id = await freshConnection(1);
    const busy = await acquireSlot(id, { label: 'Transactions (hourly)' }, FAST);
    try {
      const err = await acquireSlot(id, { label: 'late' }, { ...FAST, waitMs: 300 }).catch((e) => e);
      expect(err).toBeInstanceOf(SlotTimeoutError);
      expect(err.message).toBe('connection busy: 1 of 1 slots in use by Transactions (hourly)');
      expect(await prisma.connectionSlotWait.count({ where: { connectionId: id } })).toBe(0);
    } finally {
      await busy.release();
    }
  });

  it('a crashed holder (no heartbeat) loses its slot after the lease expires; its late release frees nothing', async () => {
    const id = await freshConnection(1);
    const crashed = await acquireSlot(id, { label: 'crashed' }, { ...FAST, leaseMs: 300, heartbeatMs: 60_000 });
    const t0 = Date.now();
    const next = await acquireSlot(id, { label: 'next' }, { ...FAST, waitMs: 5_000 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    await crashed.release(); // stale token: must not free "next"
    expect((await slotUsage(id)).inUse.map((u) => u.label)).toEqual(['next']);
    await next.release();
  });

  it('heartbeats keep a long query\'s lease alive past the lease time', async () => {
    const id = await freshConnection(1);
    const long = await acquireSlot(id, { label: 'long' }, { ...FAST, leaseMs: 300, heartbeatMs: 80 });
    const err = await acquireSlot(id, { label: 'other' }, { ...FAST, waitMs: 700 }).catch((e) => e);
    expect(err).toBeInstanceOf(SlotTimeoutError);
    await long.release();
  });

  it('a dead waiter (crashed while queued) does not block the queue', async () => {
    const id = await freshConnection(1);
    await prisma.connectionSlotWait.create({ data: { connectionId: id, holderLabel: 'ghost', requestedAt: new Date(Date.now() - 600_000), heartbeatAt: new Date(Date.now() - 600_000) } });
    const t0 = Date.now();
    await hold(id, 10);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(await prisma.connectionSlotWait.count({ where: { connectionId: id } })).toBe(0);
  });

  it('two worker processes share the limit (limit 2, 3 + 3 queries)', async () => {
    const id = await freshConnection(2);
    const run = promisify(execFile);
    const tsx = path.join(root, 'node_modules/.bin/tsx');
    const worker = (label: string) =>
      run(tsx, ['--conditions=react-server', 'test/integration/slot-worker.mts', id, '3', '300', label], {
        cwd: root,
        env: { ...process.env },
        timeout: 60_000,
      }).then(({ stdout }) => JSON.parse(stdout.trim().split('\n').pop()!) as [number, number][]);
    const [a, b] = await Promise.all([worker('worker A'), worker('worker B')]);
    expect(a).toHaveLength(3);
    expect(b).toHaveLength(3);
    expect(peak([...a, ...b])).toBe(2);
    expect((await slotUsage(id)).inUse).toEqual([]);
  }, 90_000);

  it('a run waits for a busy slot, then runs every check and releases every slot it took', async () => {
    const maintainer = await createUser(`Slots Maintainer ${tag}`);
    users.push(maintainer);
    await prisma.buMembership.create({ data: { buId, userId: maintainer, role: 'MAINTAINER' } });
    const res = await createProjectRoute(
      new Request('http://dvt.test/api', {
        method: 'POST',
        headers: as(maintainer, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          buId,
          name: `slots-run-${tag}`,
          timezone: 'UTC',
          schedule: { type: 'MANUAL' },
          source: { connection: { ...FIXTURES.sourcePg, label: 'Src' }, sqlFile: { fileName: 's.sql', content: readFixture('fixtures/checks/source_checks.sql') } },
          target: { connection: { ...FIXTURES.targetPg, label: 'Tgt' }, sqlFile: { fileName: 't.sql', content: readFixture('fixtures/checks/target_checks.sql') } },
        }),
      }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    const pid = (await res.json()).id as string;
    await prisma.connection.updateMany({ where: { projectId: pid }, data: { maxConcurrentQueries: 1 } });
    const src = await prisma.connection.findFirstOrThrow({ where: { projectId: pid, role: 'SOURCE' } });

    const blocker = await acquireSlot(src.id, { label: 'Another monitor' }, FAST);
    const created = await createRun(pid, 'MANUAL', 'reject');
    if (created.status !== 'RUNNING') throw new Error(created.status);
    const running = executeRun(created.runId);
    await sleep(1_500);
    expect((await slotUsage(src.id)).waiting).toBe(1); // the run's first source query is queued
    await blocker.release();
    await running;

    const results = await prisma.checkResult.findMany({ where: { runId: created.runId } });
    expect(results.length).toBeGreaterThan(0);
    expect(results.filter((r) => r.status === 'ERROR')).toEqual([]);
    const leases = await prisma.connectionSlotLease.findMany({ where: { connection: { projectId: pid }, expiresAt: { not: null } } });
    expect(leases).toEqual([]);
  }, 120_000);
});
