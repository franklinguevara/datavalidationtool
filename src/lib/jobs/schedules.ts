import 'server-only';
import type { PgBoss } from 'pg-boss';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { getBoss, RUN_QUEUE, type RunJobData } from './boss';

/**
 * pg-boss 12 schedules are keyed by (queue name, key). Monitors use the `run-project` queue and the key
 * `monitor/{monitorId}/{index}` (MR §2.2 names it `monitor:{id}:{n}`, but pg-boss keys cannot contain `:`,
 * D-114). Any other key on the queue is an orphan and is removed.
 */
export const monitorScheduleKey = (monitorId: string, index: number) => `monitor/${monitorId}/${index}`;
const monitorPrefix = (monitorId: string) => `monitor/${monitorId}/`;
const monitorIdOfKey = (key: string) => /^monitor\/(.+)\/\d+$/.exec(key)?.[1] ?? null;

/** Desired schedules of one monitor: one per cron expression while it is enabled and not manual. */
function desired(m: { enabled: boolean; scheduleType: string; cronExpressions: string[]; timezone: string } | null): { cron: string; tz: string }[] {
  if (!m || !m.enabled || m.scheduleType === 'MANUAL') return [];
  return m.cronExpressions.map((cron) => ({ cron, tz: m.timezone }));
}

async function apply(boss: PgBoss, monitorId: string, want: { cron: string; tz: string }[], existingKeys?: string[]): Promise<void> {
  const keys = existingKeys ?? (await boss.getSchedules(RUN_QUEUE)).map((s) => s.key);
  const wanted = new Set(want.map((_, i) => monitorScheduleKey(monitorId, i)));
  for (const k of keys) if (k.startsWith(monitorPrefix(monitorId)) && !wanted.has(k)) await boss.unschedule(RUN_QUEUE, k);
  for (const [i, d] of want.entries()) {
    const data: RunJobData = { monitorId, trigger: 'SCHEDULED' };
    await boss.schedule(RUN_QUEUE, d.cron, data, { tz: d.tz, key: monitorScheduleKey(monitorId, i) }); // upsert by (name, key)
  }
}

/** Call after a monitor is created, updated, enabled/disabled or deleted (MR §2.2). */
export async function syncMonitorSchedules(monitorId: string): Promise<void> {
  const boss = await getBoss();
  const m = await prisma.monitor.findUnique({ where: { id: monitorId }, select: { enabled: true, scheduleType: true, cronExpressions: true, timezone: true } });
  await apply(boss, monitorId, desired(m));
  logger.debug({ monitorId }, 'monitor schedules synced');
}

/** Call after a project is deleted (SPEC §7.2): schedules of monitors that no longer exist go; remaining monitors keep theirs. */
export async function syncProjectSchedules(projectId: string): Promise<void> {
  const boss = await getBoss();
  const exists = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  const keys = (await boss.getSchedules(RUN_QUEUE)).map((s) => s.key);
  const monitors = await prisma.monitor.findMany({ where: { projectId }, select: { id: true, enabled: true, scheduleType: true, cronExpressions: true, timezone: true } });
  for (const m of monitors) await apply(boss, m.id, desired(m), keys);
  if (!exists) await removeOrphans(boss, keys);
  logger.debug({ projectId, monitors: monitors.length }, 'schedules synced');
}

async function removeOrphans(boss: PgBoss, keys: string[]): Promise<number> {
  const ids = new Set((await prisma.monitor.findMany({ select: { id: true } })).map((m) => m.id));
  let removed = 0;
  for (const k of keys) {
    const mid = monitorIdOfKey(k);
    if (!mid || !ids.has(mid)) {
      await boss.unschedule(RUN_QUEUE, k);
      removed++;
    }
  }
  return removed;
}

/** Boot: every enabled monitor's schedules exist, and orphans (deleted monitors, unknown keys) are removed. */
export async function reconcileSchedules(): Promise<{ synced: number; removed: number }> {
  const boss = await getBoss();
  const keys = (await boss.getSchedules(RUN_QUEUE)).map((s) => s.key);
  const removed = await removeOrphans(boss, keys);
  const monitors = await prisma.monitor.findMany({ select: { id: true, enabled: true, scheduleType: true, cronExpressions: true, timezone: true } });
  const left = keys.filter((k) => monitorIdOfKey(k));
  for (const m of monitors) await apply(boss, m.id, desired(m), left);
  logger.info({ monitors: monitors.length, removedOrphans: removed }, 'schedules reconciled');
  return { synced: monitors.length, removed };
}
