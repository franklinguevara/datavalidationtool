import 'server-only';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { audit, SYSTEM_AUDIT, type AuditCtx } from '@/lib/repos/audit';
import { createRun } from '@/lib/runs/create-run';
import { getBoss, RUN_QUEUE, type RunJobData } from './boss';

export type RunNowResult =
  | { status: 'QUEUED'; runId: string }
  | { status: 'BUSY'; runningRunId: string }
  | { status: 'NOT_FOUND' }
  | { status: 'INVALID'; message: string };

/** "Run now" (SPEC §7.2): blocked while a run is in progress; otherwise creates the run and enqueues it. */
export async function requestManualRun(projectId: string, by: AuditCtx = SYSTEM_AUDIT): Promise<RunNowResult> {
  const created = await createRun(projectId, 'MANUAL', 'reject', by);
  if (created.status === 'NOT_FOUND' || created.status === 'BUSY') return created;
  if (created.status === 'INVALID') return { status: 'INVALID', message: created.message };
  const runId = created.runId;
  try {
    const boss = await getBoss();
    const data: RunJobData = { projectId, trigger: 'MANUAL', runId };
    await boss.send(RUN_QUEUE, data);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ projectId, runId, err: message }, 'could not enqueue manual run');
    await prisma.$transaction(async (tx) => {
      const run = await tx.run.update({
        where: { id: runId },
        data: {
          status: 'ERROR',
          rawStatus: 'ERROR',
          statusReason: 'Could not enqueue the run',
          finishedAt: new Date(),
          durationMs: 0,
        },
        select: { project: { select: { buId: true, name: true } } },
      });
      await audit(tx, { ...SYSTEM_AUDIT, action: 'run.completed', buId: run.project.buId, target: { type: 'run', id: runId, label: run.project.name }, details: { trigger: 'MANUAL', status: 'ERROR', reason: 'Could not enqueue the run' } });
    });
  }
  return { status: 'QUEUED', runId };
}
