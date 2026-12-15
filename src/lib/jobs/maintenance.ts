import 'server-only';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { audit, SYSTEM_AUDIT } from '@/lib/repos/audit';

export const STALE_REASON = 'worker interrupted';

/** Runs stuck in RUNNING longer than DVT_RUN_STALE_MINUTES → ERROR "worker interrupted" (SPEC §7.2). */
export async function recoverStaleRuns(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - env().DVT_RUN_STALE_MINUTES * 60_000);
  const candidates = await prisma.run.findMany({
    where: { status: 'RUNNING', startedAt: { lt: cutoff } },
    select: { id: true, startedAt: true, trigger: true, freshnessAttempts: true, snapshot: true, project: { select: { buId: true, name: true } } },
  });
  // A run waiting for its data (MR §2.5) may legitimately be RUNNING for its max wait, then run its checks.
  const staleMs = env().DVT_RUN_STALE_MINUTES * 60_000;
  const stale = candidates.filter((r) => {
    const maxWait = (r.snapshot as { monitor?: { freshness?: { maxWaitMinutes?: number } | null } } | null)?.monitor?.freshness?.maxWaitMinutes;
    return !maxWait || r.startedAt.getTime() + maxWait * 60_000 + staleMs < now.getTime();
  });
  for (const r of stale) {
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.run.updateMany({
        where: { id: r.id, status: 'RUNNING' },
        data: {
          status: 'ERROR',
          rawStatus: 'ERROR',
          statusReason: STALE_REASON,
          finishedAt: now,
          durationMs: now.getTime() - r.startedAt.getTime(),
        },
      });
      if (count) {
        await audit(tx, { ...SYSTEM_AUDIT, action: 'run.completed', buId: r.project.buId, target: { type: 'run', id: r.id, label: r.project.name }, details: { trigger: r.trigger, status: 'ERROR', reason: STALE_REASON } });
      }
    });
  }
  if (stale.length) logger.warn({ count: stale.length }, 'stale runs marked ERROR');
  return stale.length;
}

/** Daily cleanup: deletes runs (and, by cascade, results and defects) older than DVT_RUN_RETENTION_DAYS. */
export async function deleteExpiredRuns(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - env().DVT_RUN_RETENTION_DAYS * 86_400_000);
  const count = await prisma.$transaction(async (tx) => {
    const expired = await tx.run.findMany({
      where: { startedAt: { lt: cutoff }, status: { not: 'RUNNING' } },
      select: { id: true, project: { select: { buId: true } } },
    });
    if (!expired.length) return 0;
    await tx.run.deleteMany({ where: { id: { in: expired.map((r) => r.id) } } });
    // One summary event per BU (P2 §6 report.purged).
    const perBu = new Map<string, number>();
    for (const r of expired) perBu.set(r.project.buId, (perBu.get(r.project.buId) ?? 0) + 1);
    for (const [buId, n] of perBu) {
      await audit(tx, { ...SYSTEM_AUDIT, action: 'report.purged', buId, target: { type: 'run' }, details: { reason: 'run retention', count: n, before: cutoff.toISOString() } });
    }
    return expired.length;
  });
  if (count) logger.info({ count, cutoff }, 'expired runs deleted');
  return count;
}

/** Daily: purges soft-deleted reports past DVT_DELETED_REPORT_RETENTION_DAYS (P2 §5.3, A6); one `report.purged` per BU. */
export async function purgeDeletedRuns(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - env().DVT_DELETED_REPORT_RETENTION_DAYS * 86_400_000);
  return prisma.$transaction(async (tx) => {
    const expired = await tx.run.findMany({ where: { deletedAt: { lt: cutoff } }, select: { id: true, project: { select: { buId: true } } } });
    if (!expired.length) return 0;
    await tx.run.deleteMany({ where: { id: { in: expired.map((r) => r.id) } } });
    const perBu = new Map<string, number>();
    for (const r of expired) perBu.set(r.project.buId, (perBu.get(r.project.buId) ?? 0) + 1);
    for (const [buId, n] of perBu) {
      await audit(tx, { ...SYSTEM_AUDIT, action: 'report.purged', buId, target: { type: 'run' }, details: { reason: 'deleted report retention', count: n, deletedBefore: cutoff.toISOString() } });
    }
    return expired.length;
  });
}

/** Daily: deletes audit events older than DVT_AUDIT_RETENTION_DAYS and records one `audit.purged` summary (P2 §6). */
export async function purgeAuditEvents(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - env().DVT_AUDIT_RETENTION_DAYS * 86_400_000);
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.auditEvent.deleteMany({ where: { occurredAt: { lt: cutoff } } });
    if (count) await audit(tx, { ...SYSTEM_AUDIT, action: 'audit.purged', details: { count, before: cutoff.toISOString() } });
    return count;
  });
}

const FLOW_PURGE_BATCH = 5_000;
const PURGED_KEYS_LISTED = 200;

/**
 * Daily (FH §5): deletes flow instances that closed more than DVT_FLOW_RETENTION_DAYS ago, with their stage
 * events, transitions and triage (cascade). Open instances and instances whose triage item is still open are
 * never purged. Instances never disappear without a reason: each project gets one `flowInstance.purged` audit
 * event (count per status and flow, the cutoff and the first keys) in the same transaction as the delete.
 */
export async function purgeExpiredFlowInstances(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - env().DVT_FLOW_RETENTION_DAYS * 86_400_000);
  const expired = await prisma.flowInstance.findMany({
    where: {
      closedAt: { lt: cutoff },
      OR: [{ triage: null }, { triage: { status: { in: ['RESOLVED', 'ACCEPTED'] } } }],
    },
    orderBy: { closedAt: 'asc' },
    take: FLOW_PURGE_BATCH,
    select: { id: true, flowName: true, flowKey: true, status: true, projectId: true, project: { select: { buId: true, name: true } } },
  });
  const byProject = new Map<string, typeof expired>();
  for (const i of expired) byProject.set(i.projectId, [...(byProject.get(i.projectId) ?? []), i]);
  let total = 0;
  for (const [projectId, rows] of byProject) {
    total += await prisma.$transaction(async (tx) => {
      // Re-check inside the transaction: a run may have reopened one since the scan.
      const { count } = await tx.flowInstance.deleteMany({
        where: { id: { in: rows.map((r) => r.id) }, closedAt: { lt: cutoff }, OR: [{ triage: null }, { triage: { status: { in: ['RESOLVED', 'ACCEPTED'] } } }] },
      });
      if (!count) return 0;
      const tally = (f: (r: (typeof rows)[number]) => string) => rows.reduce<Record<string, number>>((m, r) => ({ ...m, [f(r)]: (m[f(r)] ?? 0) + 1 }), {});
      await audit(tx, {
        ...SYSTEM_AUDIT,
        action: 'flowInstance.purged',
        buId: rows[0].project.buId,
        target: { type: 'project', id: projectId, label: rows[0].project.name },
        details: {
          reason: 'flow retention',
          count,
          closedBefore: cutoff.toISOString(),
          retentionDays: env().DVT_FLOW_RETENTION_DAYS,
          byStatus: tally((r) => r.status),
          byFlow: tally((r) => r.flowName),
          flowKeys: rows.slice(0, PURGED_KEYS_LISTED).map((r) => `${r.flowName}:${r.flowKey}`),
          moreKeys: Math.max(0, rows.length - PURGED_KEYS_LISTED),
        },
      });
      return count;
    });
  }
  if (total) logger.info({ count: total, cutoff }, 'expired flow instances purged');
  return total;
}
