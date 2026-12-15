import 'server-only';
import type { Job } from 'pg-boss';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { createRun } from '@/lib/runs/create-run';
import { executeRun } from '@/lib/runs/execute-run';
import { setWorkerRunning } from '@/lib/worker-state';
import { env } from '@/lib/env';
import { ENTRA_SYNC_QUEUE, getBoss, MAINTENANCE_QUEUE, RUN_QUEUE, stopBoss, SUGGESTION_QUEUE } from './boss';
import { handleSuggestionJob } from './suggestions';
import { syncEntraUsers } from './entra-sync';
import { deleteExpiredRuns, purgeAuditEvents, purgeDeletedRuns, recoverStaleRuns } from './maintenance';
import { reconcileSchedules } from './schedules';
import { runScheduledMonitor } from './monitor-runs';
import { prisma } from '@/lib/db';

const runJobSchema = z.union([
  z.object({ monitorId: z.string().min(1), trigger: z.literal('SCHEDULED') }),
  z.object({ projectId: z.string().min(1), trigger: z.enum(['MANUAL', 'SCHEDULED']), runId: z.string().min(1).optional() }),
  z.object({ runId: z.string().min(1) }),
]);

/**
 * Runs of different monitors may run side by side; one monitor never overlaps (createMonitorRun guard).
 * Each query still waits for a slot on its connection (MR §3), which is what protects the databases.
 */
const RUN_CONCURRENCY = 4;

/** Handles one run-project job. Never throws: a failing run must not crash the worker (SPEC §14). */
export async function handleRunJob(data: unknown): Promise<void> {
  const parsed = runJobSchema.safeParse(data);
  if (!parsed.success) {
    logger.error({ issues: parsed.error.issues.map((i) => i.message) }, 'invalid run-project job ignored');
    return;
  }
  const job = parsed.data;
  try {
    if ('monitorId' in job) {
      await runScheduledMonitor(job.monitorId);
      return;
    }
    if (!('projectId' in job) || job.runId) {
      await executeRun(job.runId!);
      return;
    }
    const { projectId, trigger } = job;
    // A schedule tick from before monitors: run the project's Default monitor (D-119).
    const monitor = await prisma.monitor.findFirst({ where: { projectId, syncFromProject: true }, select: { id: true } });
    if (monitor) {
      await runScheduledMonitor(monitor.id);
      return;
    }
    const created = await createRun(projectId, trigger, 'skip');
    if (created.status === 'NOT_FOUND') {
      logger.warn({ projectId }, 'scheduled job for a deleted project ignored');
    } else if (created.status === 'SKIPPED') {
      logger.info({ projectId, runId: created.runId }, 'run skipped: previous run still in progress');
    } else if (created.status === 'INVALID') {
      logger.warn({ projectId, runId: created.runId }, created.message);
    } else if (created.status === 'RUNNING') {
      await executeRun(created.runId);
    }
  } catch (err) {
    logger.error({ job, err: err instanceof Error ? err.message : String(err) }, 'run job failed');
  }
}

async function handleMaintenance(): Promise<void> {
  try {
    await recoverStaleRuns();
    await deleteExpiredRuns();
    await purgeDeletedRuns();
    await purgeAuditEvents();
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'maintenance failed');
  }
}

let started = false;

/** Boot (SPEC §4.2, §7.2): recover stale runs, reconcile schedules, start consuming jobs. */
export async function startWorker(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const boss = await getBoss();
    await recoverStaleRuns();
    await reconcileSchedules();
    await boss.schedule(MAINTENANCE_QUEUE, '15 3 * * *', {}, { tz: 'UTC', key: 'daily' });
    // P2 §3.4: daily Entra sync (retries at the next scheduled time if Graph is unreachable).
    await boss.schedule(ENTRA_SYNC_QUEUE, env().DVT_ENTRA_SYNC_CRON, {}, { tz: 'UTC', key: 'daily' });
    await boss.work<unknown>(
      RUN_QUEUE,
      { localConcurrency: RUN_CONCURRENCY, pollingIntervalSeconds: 2 },
      async (jobs: Job<unknown>[]) => {
        for (const job of jobs) await handleRunJob(job.data);
      },
    );
    await boss.work<unknown>(MAINTENANCE_QUEUE, async () => handleMaintenance());
    await boss.work<unknown>(SUGGESTION_QUEUE, async (jobs: Job<unknown>[]) => {
      for (const job of jobs) await handleSuggestionJob(job.data);
    });
    await boss.work<unknown>(ENTRA_SYNC_QUEUE, async () => {
      await syncEntraUsers();
    });
    setWorkerRunning(true);
    logger.info('job worker started');
  } catch (err) {
    started = false;
    setWorkerRunning(false);
    throw err;
  }
}

export async function stopWorker(): Promise<void> {
  setWorkerRunning(false);
  started = false;
  await stopBoss();
}
