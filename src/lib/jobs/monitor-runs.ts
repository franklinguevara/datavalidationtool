import 'server-only';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { chainFires, type ChainCondition } from '@/lib/monitors/chain';
import { SYSTEM_AUDIT, type AuditCtx } from '@/lib/repos/audit';
import { createMonitorRun } from '@/lib/runs/create-monitor-run';
import { migrateProject } from '@/lib/repos/monitor-migration';
import type { TimeWindow } from '@/lib/windows';
import { enqueueRun } from './enqueue';

export type RunNowResult =
  | { status: 'QUEUED'; runId: string }
  | { status: 'BUSY'; runningRunId: string }
  | { status: 'NOT_FOUND' }
  | { status: 'INVALID'; message: string };

/** Run now on a monitor (MR §2.2, §13): optional check subset and custom window; 409 while it runs. */
export async function requestMonitorRun(
  monitorId: string,
  opts: { checks?: string[]; window?: TimeWindow } = {},
  by: AuditCtx = SYSTEM_AUDIT,
): Promise<RunNowResult> {
  const r = await createMonitorRun(monitorId, { trigger: 'MANUAL', onBusy: 'reject', by, checks: opts.checks, window: opts.window });
  if (r.status === 'NOT_FOUND' || r.status === 'BUSY') return r;
  if (r.status === 'INVALID') return { status: 'INVALID', message: r.message };
  if (r.status === 'SKIPPED') return { status: 'BUSY', runningRunId: r.runId }; // not reached with onBusy 'reject'
  await enqueueRun(r.runId);
  return { status: 'QUEUED', runId: r.runId };
}

export type ProjectRunNowResult =
  | { status: 'QUEUED'; runIds: string[]; busy: string[] }
  | { status: 'BUSY'; runningRunId: string }
  | { status: 'INVALID'; message: string }
  | { status: 'NOT_FOUND' };

/**
 * "Run now" on a project (MR §13): every enabled monitor, each with its own overlap protection.
 * BUSY only when every monitor is already running.
 */
export async function requestProjectRun(projectId: string, by: AuditCtx = SYSTEM_AUDIT): Promise<ProjectRunNowResult> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) return { status: 'NOT_FOUND' };
  let monitors = await prisma.monitor.findMany({ where: { projectId, enabled: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!monitors.length && !(await prisma.monitor.count({ where: { projectId } }))) {
    // Not migrated yet (MR §11.1): migrate now, so the project form keeps working (D-119).
    const report = await migrateProject(projectId, { dryRun: false });
    if (report.problems.length) return { status: 'INVALID', message: `Checks cannot run until the project is fixed: ${report.problems.join('; ')}` };
    monitors = await prisma.monitor.findMany({ where: { projectId, enabled: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  }
  if (!monitors.length) return { status: 'INVALID', message: 'This project has no enabled monitor to run' };
  const runIds: string[] = [];
  const busy: string[] = [];
  const problems: string[] = [];
  for (const m of monitors) {
    const r = await requestMonitorRun(m.id, {}, by);
    if (r.status === 'QUEUED') runIds.push(r.runId);
    else if (r.status === 'BUSY') busy.push(r.runningRunId);
    else if (r.status === 'INVALID') problems.push(r.message);
  }
  if (runIds.length) return { status: 'QUEUED', runIds, busy };
  if (busy.length) return { status: 'BUSY', runningRunId: busy[0]! };
  return { status: 'INVALID', message: problems[0] ?? 'Nothing to run' };
}

/** A monitor's schedule tick: a SKIPPED run when it is still running (MR §2.2). Disabled monitors never run on schedule. */
export async function runScheduledMonitor(monitorId: string): Promise<void> {
  const m = await prisma.monitor.findUnique({ where: { id: monitorId }, select: { enabled: true } });
  if (!m) {
    logger.warn({ monitorId }, 'schedule tick for a deleted monitor ignored');
    return;
  }
  if (!m.enabled) {
    logger.info({ monitorId }, 'schedule tick for a disabled monitor ignored');
    return;
  }
  const r = await createMonitorRun(monitorId, { trigger: 'SCHEDULED', onBusy: 'skip' });
  if (r.status === 'RUNNING') await enqueueRun(r.runId);
  else if (r.status === 'SKIPPED') logger.info({ monitorId, runId: r.runId }, 'run skipped: previous run still in progress');
  else if (r.status === 'INVALID') logger.warn({ monitorId, runId: 'runId' in r ? r.runId : undefined }, r.message);
}

/** How many chained runs led to this one (0 for a run started by a schedule or a person). */
async function chainDepth(runId: string, limit: number): Promise<number> {
  let depth = 0;
  let current: string | null = runId;
  while (current && depth <= limit) {
    const r: { upstreamRunId: string | null } | null = await prisma.run.findUnique({ where: { id: current }, select: { upstreamRunId: true } });
    if (!r?.upstreamRunId) break;
    depth++;
    current = r.upstreamRunId;
  }
  return depth;
}

/**
 * MR §2.3: after a monitor run finishes, start the downstream monitors whose condition holds, each as a
 * CHAINED run that inherits this run's window unless it has its own. Never throws.
 */
export async function startDownstream(runId: string): Promise<string[]> {
  const started: string[] = [];
  try {
    const run = await prisma.run.findUnique({
      where: { id: runId },
      select: { id: true, status: true, monitorId: true, windowStart: true, windowEnd: true, monitor: { select: { downstream: { select: { downstreamId: true, condition: true, downstream: { select: { enabled: true } } } } } } },
    });
    if (!run?.monitorId || !run.monitor || run.status === 'RUNNING') return started;
    const links = run.monitor.downstream.filter((l) => l.downstream.enabled && chainFires(l.condition as ChainCondition, run.status));
    if (!links.length) return started;
    const maxDepth = env().DVT_MAX_CHAIN_DEPTH;
    if ((await chainDepth(run.id, maxDepth)) + 1 > maxDepth) {
      logger.warn({ runId, maxDepth }, 'chain depth limit reached; downstream monitors not started');
      return started;
    }
    const window = run.windowStart && run.windowEnd ? { start: run.windowStart, end: run.windowEnd } : null;
    for (const l of links) {
      const r = await createMonitorRun(l.downstreamId, { trigger: 'CHAINED', onBusy: 'skip', upstream: { runId: run.id, window } });
      if (r.status === 'RUNNING' && (await enqueueRun(r.runId))) started.push(r.runId);
      else if (r.status === 'SKIPPED') logger.info({ monitorId: l.downstreamId, runId: r.runId }, 'chained run skipped: monitor still running');
    }
  } catch (err) {
    logger.error({ runId, err: err instanceof Error ? err.message : String(err) }, 'could not start downstream monitors');
  }
  return started;
}
