import 'server-only';
import type { PgBoss } from 'pg-boss';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { getBoss, RUN_QUEUE, type RunJobData } from './boss';

/**
 * pg-boss 12 schedules are keyed by (queue name, key). DVT uses the `run-project` queue and the
 * key `project/{projectId}/{index}` (SPEC §7.2 names it `project:{projectId}:{index}`, but pg-boss keys
 * cannot contain `:`; see docs/decisions.md).
 */
export const scheduleKey = (projectId: string, index: number) => `project/${projectId}/${index}`;
const projectPrefix = (projectId: string) => `project/${projectId}/`;
const projectIdOfKey = (key: string) => /^project\/(.+)\/\d+$/.exec(key)?.[1] ?? null;

/** Desired schedules: one per cron expression of an enabled project. */
async function desiredFor(projectId: string): Promise<{ cron: string; tz: string }[]> {
  const p = await prisma.project.findUnique({
    where: { id: projectId },
    select: { enabled: true, scheduleType: true, cronExpressions: true, timezone: true },
  });
  if (!p || !p.enabled || p.scheduleType === 'MANUAL') return [];
  return p.cronExpressions.map((cron) => ({ cron, tz: p.timezone }));
}

async function apply(
  boss: PgBoss,
  projectId: string,
  desired: { cron: string; tz: string }[],
): Promise<void> {
  const existing = (await boss.getSchedules(RUN_QUEUE)).filter((s) =>
    s.key.startsWith(projectPrefix(projectId)),
  );
  const wantedKeys = new Set(desired.map((_, i) => scheduleKey(projectId, i)));
  for (const s of existing) {
    if (!wantedKeys.has(s.key)) await boss.unschedule(RUN_QUEUE, s.key);
  }
  for (const [i, d] of desired.entries()) {
    const data: RunJobData = { projectId, trigger: 'SCHEDULED' };
    // schedule() upserts by (name, key).
    await boss.schedule(RUN_QUEUE, d.cron, data, { tz: d.tz, key: scheduleKey(projectId, i) });
  }
}

/** Call after a project is created, updated, enabled/disabled or deleted (SPEC §7.2). */
export async function syncProjectSchedules(projectId: string): Promise<void> {
  const boss = await getBoss();
  await apply(boss, projectId, await desiredFor(projectId));
  logger.debug({ projectId }, 'schedules synced');
}

/** Boot: every enabled project's schedules exist; orphans (deleted/disabled projects) are removed. */
export async function reconcileSchedules(): Promise<{ synced: number; removed: number }> {
  const boss = await getBoss();
  const projects = await prisma.project.findMany({ select: { id: true } });
  const ids = new Set(projects.map((p) => p.id));
  let removed = 0;
  for (const s of await boss.getSchedules(RUN_QUEUE)) {
    const pid = projectIdOfKey(s.key);
    if (!pid || !ids.has(pid)) {
      await boss.unschedule(RUN_QUEUE, s.key);
      removed++;
    }
  }
  for (const p of projects) await apply(boss, p.id, await desiredFor(p.id));
  logger.info({ projects: projects.length, removedOrphans: removed }, 'schedules reconciled');
  return { synced: projects.length, removed };
}
