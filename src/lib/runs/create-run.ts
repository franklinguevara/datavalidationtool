import 'server-only';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import type { Prisma } from '@/generated/prisma/client';
import { blockingPairingProblem, pairStoredFiles } from '@/lib/projects/pairing';
import { buildSnapshot } from './snapshot';

export const OVERLAP_REASON = 'previous run still in progress';

export type CreateRunResult =
  | { status: 'RUNNING'; runId: string }
  | { status: 'SKIPPED'; runId: string }
  | { status: 'BUSY'; runningRunId: string }
  /** The stored queries files have errors or do not pair: the project cannot run (SPEC §5.3). */
  | { status: 'INVALID'; message: string; runId?: string }
  | { status: 'NOT_FOUND' };

/**
 * Creates a run with the no-overlap guard (SPEC §7.2). A per-project advisory lock serializes
 * concurrent callers (several ECS tasks, or a schedule tick racing "Run now").
 * - `onBusy: 'skip'` (scheduled): records a SKIPPED run so the history shows it.
 * - `onBusy: 'reject'` (Run now): creates nothing and reports the run in progress (API → 409).
 */
export async function createRun(
  projectId: string,
  trigger: 'MANUAL' | 'SCHEDULED',
  onBusy: 'skip' | 'reject',
  /** The user who pressed "Run now" (P2 §5.1); null for scheduled runs (system actor). */
  triggeredByUserId: string | null = null,
): Promise<CreateRunResult> {
  const e = env();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dvt-run:${projectId}`}))`;
    const project = await tx.project.findUnique({
      where: { id: projectId },
      include: { connections: true, checks: true },
    });
    if (!project) return { status: 'NOT_FOUND' } as const;

    const running = await tx.run.findFirst({ where: { projectId, status: 'RUNNING' }, select: { id: true } });
    if (running && onBusy === 'reject') return { status: 'BUSY', runningRunId: running.id } as const;

    const problem = blockingPairingProblem(
      pairStoredFiles(
        project.connections.find((c) => c.role === 'SOURCE')?.sqlFileContent,
        project.connections.find((c) => c.role === 'TARGET')?.sqlFileContent,
      ),
    );
    const snapshot = buildSnapshot(project, {
      maxRowsPerCheck: e.DVT_MAX_ROWS_PER_CHECK,
      maxDefectsStoredPerCheck: e.DVT_MAX_DEFECTS_STORED_PER_CHECK,
    });
    const now = new Date();
    if (problem && !running) {
      const message = `Checks cannot run until the queries files are fixed: ${problem}`;
      if (onBusy === 'reject') return { status: 'INVALID', message } as const;
      // Scheduled: record it so the history shows why nothing ran.
      const run = await tx.run.create({
        data: {
          projectId,
          trigger,
          status: 'ERROR',
          rawStatus: 'ERROR',
          statusReason: message,
          startedAt: now,
          finishedAt: now,
          durationMs: 0,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      return { status: 'INVALID', message, runId: run.id } as const;
    }
    if (running) {
      const run = await tx.run.create({
        data: {
          projectId,
          trigger,
          status: 'SKIPPED',
          rawStatus: 'SKIPPED',
          statusReason: OVERLAP_REASON,
          startedAt: now,
          finishedAt: now,
          durationMs: 0,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      return { status: 'SKIPPED', runId: run.id } as const;
    }
    const run = await tx.run.create({
      data: {
        projectId,
        trigger,
        status: 'RUNNING',
        rawStatus: 'RUNNING',
        triggeredByUserId,
        startedAt: now,
        checksTotal: snapshot.checks.length,
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    return { status: 'RUNNING', runId: run.id } as const;
  });
}
