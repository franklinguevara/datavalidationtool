import 'server-only';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { audit, SYSTEM_AUDIT } from '@/lib/repos/audit';
import { getBoss, RUN_QUEUE, type RunJobData } from './boss';

/**
 * Queues the execution of a RUNNING run, now or at `startAfter` (freshness retries, MR §2.5). If the job
 * cannot be queued the run ends as ERROR, so nothing stays RUNNING forever.
 */
export async function enqueueRun(runId: string, startAfter?: Date): Promise<boolean> {
  try {
    const boss = await getBoss();
    const data: RunJobData = { runId };
    await boss.send(RUN_QUEUE, data, startAfter ? { startAfter } : undefined);
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ runId, err: message }, 'could not enqueue run');
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.run.updateMany({
        where: { id: runId, status: 'RUNNING' },
        data: { status: 'ERROR', rawStatus: 'ERROR', statusReason: 'Could not enqueue the run', finishedAt: new Date(), durationMs: 0 },
      });
      if (!count) return;
      const run = await tx.run.findUniqueOrThrow({ where: { id: runId }, select: { trigger: true, project: { select: { buId: true, name: true } } } });
      await audit(tx, { ...SYSTEM_AUDIT, action: 'run.completed', buId: run.project.buId, target: { type: 'run', id: runId, label: run.project.name }, details: { trigger: run.trigger, status: 'ERROR', reason: 'Could not enqueue the run' } });
    });
    return false;
  }
}
