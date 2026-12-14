import 'server-only';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { backoffDelays, busyMessage, effectiveLimit, mayTakeSlot } from '@/lib/connectors/slot-policy';

/**
 * Connection slots (SPEC_MONITORS_AND_RULES §3, C5; D-117): every query DVT sends to a validated database
 * holds one of its connection's slots (1..maxConcurrentQueries) for its duration, across every worker
 * process. Grants are decided in a short transaction under a per-connection advisory lock, oldest waiter
 * first, on the database clock. Holders heartbeat; a lease 2 minutes past its last heartbeat is free
 * again (crashed worker). Waiters heartbeat too and a silent one is dropped. Release in `finally`.
 */

export class SlotTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SlotTimeoutError';
  }
}

export interface SlotHolder {
  /** Shown in "connection busy … in use by X" and the live slots view (monitor or project name). */
  label: string;
  runId?: string | null;
  checkName?: string | null;
}

export interface SlotTiming {
  /** Give up after this long (default DVT_SLOT_WAIT_MINUTES; Test connection uses 10 s). */
  waitMs?: number;
  leaseMs?: number;
  heartbeatMs?: number;
  pollMinMs?: number;
  pollMaxMs?: number;
}

export interface SlotLease {
  connectionId: string;
  slot: number;
  release(): Promise<void>;
}

const DEFAULTS = { leaseMs: 120_000, heartbeatMs: 30_000, pollMinMs: 1_000, pollMaxMs: 10_000 };

const lockKey = (connectionId: string) => `dvt-slot:${connectionId}`;

async function limitOf(connectionId: string): Promise<number> {
  const c = await prisma.connection.findUnique({ where: { id: connectionId }, select: { maxConcurrentQueries: true } });
  if (!c) throw new Error('connection not found');
  return effectiveLimit(c.maxConcurrentQueries, env().DVT_MAX_CONNECTION_CONCURRENCY);
}

/** Makes sure slot rows 1..limit exist (they are never deleted; slots above the limit are ignored). */
async function ensureSlots(connectionId: string, limit: number): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "ConnectionSlotLease" ("connectionId", "slot")
    SELECT ${connectionId}, s FROM generate_series(1, ${limit}::int) AS s
    ON CONFLICT DO NOTHING`;
}

type Attempt = { granted: true; slot: number } | { granted: false };

/** One grant attempt: refresh my waiter row, drop dead waiters, take a free slot if it is my turn. */
async function attempt(connectionId: string, waiterId: string, limit: number, holder: SlotHolder, token: string, leaseMs: number): Promise<Attempt> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(connectionId)}, 0))`;
    await tx.$executeRaw`DELETE FROM "ConnectionSlotWait" WHERE "connectionId" = ${connectionId} AND "heartbeatAt" < now() - (${leaseMs}::int * interval '1 millisecond')`;
    const me = await tx.$executeRaw`UPDATE "ConnectionSlotWait" SET "heartbeatAt" = now() WHERE "id" = ${waiterId}`;
    if (me === 0) {
      // Dropped as dead (e.g. a long GC pause): queue again at the back.
      await tx.$executeRaw`
        INSERT INTO "ConnectionSlotWait" ("id", "connectionId", "runId", "holderLabel", "requestedAt", "heartbeatAt")
        VALUES (${waiterId}, ${connectionId}, ${holder.runId ?? null}, ${holder.label}, now(), now())`;
      return { granted: false } as const;
    }
    const ahead = await tx.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "ConnectionSlotWait" w, "ConnectionSlotWait" m
       WHERE m."id" = ${waiterId} AND w."connectionId" = ${connectionId} AND (w."requestedAt", w."id") < (m."requestedAt", m."id")`;
    const free = await tx.$queryRaw<{ slot: number }[]>`
      SELECT "slot" FROM "ConnectionSlotLease"
       WHERE "connectionId" = ${connectionId} AND "slot" <= ${limit} AND ("expiresAt" IS NULL OR "expiresAt" < now())
       ORDER BY "slot" FOR UPDATE SKIP LOCKED`;
    if (!mayTakeSlot({ waitersAhead: Number(ahead[0]?.n ?? 0), freeSlots: free.length })) return { granted: false } as const;
    const slot = free[0].slot;
    await tx.$executeRaw`
      UPDATE "ConnectionSlotLease"
         SET "token" = ${token}, "runId" = ${holder.runId ?? null}, "checkName" = ${holder.checkName ?? null},
             "holderLabel" = ${holder.label}, "leasedAt" = now(), "heartbeatAt" = now(),
             "expiresAt" = now() + (${leaseMs}::int * interval '1 millisecond')
       WHERE "connectionId" = ${connectionId} AND "slot" = ${slot}`;
    await tx.$executeRaw`DELETE FROM "ConnectionSlotWait" WHERE "id" = ${waiterId}`;
    return { granted: true, slot } as const;
  });
}

async function holders(connectionId: string, limit: number): Promise<(string | null)[]> {
  const rows = await prisma.$queryRaw<{ holderLabel: string | null }[]>`
    SELECT "holderLabel" FROM "ConnectionSlotLease"
     WHERE "connectionId" = ${connectionId} AND "slot" <= ${limit} AND "expiresAt" >= now() ORDER BY "leasedAt"`;
  return rows.map((r) => r.holderLabel);
}

/** Waits for a slot (FIFO) and leases it. Throws SlotTimeoutError after `waitMs`. */
export async function acquireSlot(connectionId: string, holder: SlotHolder, timing: SlotTiming = {}): Promise<SlotLease> {
  const t = { ...DEFAULTS, waitMs: env().DVT_SLOT_WAIT_MINUTES * 60_000, ...timing };
  const limit = await limitOf(connectionId);
  await ensureSlots(connectionId, limit);
  const token = randomUUID();
  const waiterId = randomUUID();
  await prisma.$executeRaw`
    INSERT INTO "ConnectionSlotWait" ("id", "connectionId", "runId", "holderLabel", "requestedAt", "heartbeatAt")
    VALUES (${waiterId}, ${connectionId}, ${holder.runId ?? null}, ${holder.label}, clock_timestamp(), now())`;

  const deadline = Date.now() + t.waitMs;
  const delays = backoffDelays(t.pollMinMs, t.pollMaxMs);
  let slot: number | null = null;
  try {
    for (;;) {
      const a = await attempt(connectionId, waiterId, limit, holder, token, t.leaseMs);
      if (a.granted) {
        slot = a.slot;
        break;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new SlotTimeoutError(busyMessage(limit, await holders(connectionId, limit)));
      await sleep(Math.min(delays.next().value, left));
    }
  } finally {
    if (slot === null) await prisma.$executeRaw`DELETE FROM "ConnectionSlotWait" WHERE "id" = ${waiterId}`.catch(() => undefined);
  }

  const granted = slot;
  const beat = setInterval(() => {
    void prisma.$executeRaw`
      UPDATE "ConnectionSlotLease" SET "heartbeatAt" = now(), "expiresAt" = now() + (${t.leaseMs}::int * interval '1 millisecond')
       WHERE "connectionId" = ${connectionId} AND "slot" = ${granted} AND "token" = ${token}`.catch(() => undefined);
  }, t.heartbeatMs);
  beat.unref();
  let released = false;
  return {
    connectionId,
    slot: granted,
    async release() {
      if (released) return;
      released = true;
      clearInterval(beat);
      await prisma.$executeRaw`
        UPDATE "ConnectionSlotLease"
           SET "token" = NULL, "runId" = NULL, "checkName" = NULL, "holderLabel" = NULL,
               "leasedAt" = NULL, "heartbeatAt" = NULL, "expiresAt" = NULL
         WHERE "connectionId" = ${connectionId} AND "slot" = ${granted} AND "token" = ${token}`;
    },
  };
}

/** Runs `fn` while holding a slot on the connection; the slot is released in `finally`. */
export async function withSlot<T>(connectionId: string, holder: SlotHolder, fn: () => Promise<T>, timing?: SlotTiming): Promise<T> {
  const lease = await acquireSlot(connectionId, holder, timing);
  try {
    return await fn();
  } finally {
    await lease.release().catch(() => undefined);
  }
}

/** Live slot usage for the Connections tab (MR §12.2): "2 of 3 in use: X, Y". */
export async function slotUsage(connectionId: string): Promise<{ limit: number; inUse: { slot: number; label: string | null; checkName: string | null; since: Date | null }[]; waiting: number }> {
  const limit = await limitOf(connectionId);
  const inUse = await prisma.$queryRaw<{ slot: number; label: string | null; checkName: string | null; since: Date | null }[]>`
    SELECT "slot", "holderLabel" AS label, "checkName", "leasedAt" AS since FROM "ConnectionSlotLease"
     WHERE "connectionId" = ${connectionId} AND "slot" <= ${limit} AND "expiresAt" >= now() ORDER BY "slot"`;
  const waiting = await prisma.connectionSlotWait.count({ where: { connectionId } });
  return { limit, inUse, waiting };
}
