import 'server-only';
import { PgBoss } from 'pg-boss';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';

export const RUN_QUEUE = 'run-project';
export const MAINTENANCE_QUEUE = 'dvt-maintenance';
export const ENTRA_SYNC_QUEUE = 'dvt-entra-sync';
/** MR §9.3: rebuild a project's rule suggestions (after runs and decisions); `{ projectId }`, one queued per project. */
export const SUGGESTION_QUEUE = 'dvt-suggestions';
export const PGBOSS_SCHEMA = 'pgboss';

/**
 * Jobs on the run queue:
 * - `{ runId }`: execute an existing RUNNING run (Run now, chained runs, freshness retries).
 * - `{ monitorId, trigger: 'SCHEDULED' }`: a monitor's schedule tick (MR §2.2).
 * - `{ projectId, trigger, runId? }`: jobs queued before monitors (schedules `project/{id}/{n}`); they run the
 *   project's Default monitor until boot reconciliation removes those schedules.
 */
export type RunJobData =
  | { runId: string }
  | { monitorId: string; trigger: 'SCHEDULED' }
  | { projectId: string; trigger: 'MANUAL' | 'SCHEDULED'; runId?: string };

const g = globalThis as unknown as { __dvtBoss?: Promise<PgBoss> };

/**
 * One pg-boss instance per process (survives dev hot reloads). Web-only processes
 * (DVT_WORKER_ENABLED=false) still use it to send jobs and manage schedules, but do not
 * process cron ticks or run maintenance.
 */
export function getBoss(): Promise<PgBoss> {
  g.__dvtBoss ??= (async () => {
    const e = env();
    const boss = new PgBoss({
      connectionString: e.DATABASE_URL,
      schema: PGBOSS_SCHEMA,
      application_name: 'dvt',
      schedule: e.DVT_WORKER_ENABLED,
      supervise: e.DVT_WORKER_ENABLED,
    });
    boss.on('error', (err: Error) => logger.error({ err: err.message }, 'pg-boss error'));
    await boss.start();
    // A failed run is a result, not a crash: never retry (SPEC §7.2).
    await ensureQueue(boss, RUN_QUEUE, {
      retryLimit: 0,
      expireInSeconds: 12 * 3600,
      retentionSeconds: 7 * 86400,
    });
    await ensureQueue(boss, MAINTENANCE_QUEUE, { retryLimit: 0, expireInSeconds: 3600 });
    await ensureQueue(boss, ENTRA_SYNC_QUEUE, { retryLimit: 0, expireInSeconds: 3600 });
    await ensureQueue(boss, SUGGESTION_QUEUE, { policy: 'stately', retryLimit: 1, expireInSeconds: 900, retentionSeconds: 86400 });
    return boss;
  })().catch((err) => {
    g.__dvtBoss = undefined;
    throw err;
  });
  return g.__dvtBoss;
}

async function ensureQueue(
  boss: PgBoss,
  name: string,
  options: Parameters<PgBoss['createQueue']>[1],
): Promise<void> {
  if (await boss.getQueue(name)) {
    // A queue's policy is fixed at creation; pg-boss refuses an update that names one, even unchanged.
    const rest = { ...options };
    delete rest.policy;
    await boss.updateQueue(name, rest);
  } else await boss.createQueue(name, options);
}

export async function stopBoss(): Promise<void> {
  const pending = g.__dvtBoss;
  g.__dvtBoss = undefined;
  if (!pending) return;
  const boss = await pending.catch(() => null);
  await boss?.stop({ graceful: true, timeout: 30_000 });
}
