import 'server-only';
import type { Job } from 'pg-boss';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { executeRun } from '@/lib/runs/execute-run';
import { setWorkerRunning } from '@/lib/worker-state';
import { env } from '@/lib/env';
import { ENTRA_SYNC_QUEUE, getBoss, MAINTENANCE_QUEUE, RUN_QUEUE, stopBoss, SUGGESTION_QUEUE } from './boss';
import { handleSuggestionJob } from './suggestions';
import { syncEntraUsers } from './entra-sync';
import { deleteExpiredRuns, purgeAuditEvents, purgeDeletedRuns, purgeExpiredFlowInstances, recoverStaleRuns } from './maintenance';
import { reconcileSchedules } from './schedules';
import { runScheduledMonitor } from './monitor-runs';

const runJobSchema = z.union([
  z.object({ monitorId: z.string().min(1), trigger: z.literal('SCHEDULED') }),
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
    await executeRun(job.runId);
  } catch (err) {
    logger.error({ job, err: err instanceof Error ? err.message : String(err) }, 'run job failed');
  }
}

async function handleMaintenance(): Promise<void> {
  try {
    await recoverStaleRuns();
    await deleteExpiredRuns();
    await purgeDeletedRuns();
    await purgeExpiredFlowInstances();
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
