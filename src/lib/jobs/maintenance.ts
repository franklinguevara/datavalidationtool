import 'server-only';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';

export const STALE_REASON = 'worker interrupted';

/** Runs stuck in RUNNING longer than DVT_RUN_STALE_MINUTES → ERROR "worker interrupted" (SPEC §7.2). */
export async function recoverStaleRuns(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - env().DVT_RUN_STALE_MINUTES * 60_000);
  const stale = await prisma.run.findMany({
    where: { status: 'RUNNING', startedAt: { lt: cutoff } },
    select: { id: true, startedAt: true },
  });
  for (const r of stale) {
    await prisma.run.updateMany({
      where: { id: r.id, status: 'RUNNING' },
      data: {
        status: 'ERROR',
        rawStatus: 'ERROR',
        statusReason: STALE_REASON,
        finishedAt: now,
        durationMs: now.getTime() - r.startedAt.getTime(),
      },
    });
  }
  if (stale.length) logger.warn({ count: stale.length }, 'stale runs marked ERROR');
  return stale.length;
}

/** Daily cleanup: deletes runs (and, by cascade, results and defects) older than DVT_RUN_RETENTION_DAYS. */
export async function deleteExpiredRuns(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - env().DVT_RUN_RETENTION_DAYS * 86_400_000);
  const { count } = await prisma.run.deleteMany({
    where: { startedAt: { lt: cutoff }, status: { not: 'RUNNING' } },
  });
  if (count) logger.info({ count, cutoff }, 'expired runs deleted');
  return count;
}
