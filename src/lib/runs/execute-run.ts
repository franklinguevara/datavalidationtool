import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { connectionFromRecord } from '@/lib/connections';
import { openConnector, type ConnectionConfig, type OpenConnector } from '@/lib/connectors';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { runCheck, type CheckOutcome, type Side } from './check-runner';
import type { RunSnapshot, SnapshotCheck } from './snapshot';
import { runStatusFrom } from './status';

const DEFECT_BATCH = 1000;

interface Lane {
  source: OpenConnector;
  target: OpenConnector;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Opens SOURCE and TARGET in parallel; on failure closes whatever opened (SPEC §8.1). */
async function openLane(
  source: ConnectionConfig,
  target: ConnectionConfig,
): Promise<{ ok: true; lane: Lane } | { ok: false; side: Side; message: string }> {
  const [s, t] = await Promise.allSettled([openConnector(source), openConnector(target)]);
  if (s.status === 'fulfilled' && t.status === 'fulfilled')
    return { ok: true, lane: { source: s.value, target: t.value } };
  if (s.status === 'fulfilled') await s.value.release();
  if (t.status === 'fulfilled') await t.value.release();
  if (s.status === 'rejected') {
    const extra = t.status === 'rejected' ? `; target: ${msg(t.reason)}` : '';
    return { ok: false, side: 'SOURCE', message: `source: ${msg(s.reason)}${extra}` };
  }
  return { ok: false, side: 'TARGET', message: `target: ${msg((t as PromiseRejectedResult).reason)}` };
}

/** Persists one check result and its (capped) defects immediately, so the report fills in live. */
async function persistOutcome(runId: string, o: CheckOutcome): Promise<void> {
  const cr = await prisma.checkResult.create({
    data: {
      runId,
      checkName: o.checkName,
      status: o.status,
      errorSide: o.errorSide,
      errorMessage: o.errorMessage,
      sourceRowCount: o.sourceRowCount,
      targetRowCount: o.targetRowCount,
      sourceDurationMs: o.sourceDurationMs,
      targetDurationMs: o.targetDurationMs,
      defectCount: o.defectCount,
      defectsStored: o.defects.length,
      defectSummary: (o.defectSummary ?? undefined) as Prisma.InputJsonValue | undefined,
    },
    select: { id: true },
  });
  for (let i = 0; i < o.defects.length; i += DEFECT_BATCH) {
    await prisma.defect.createMany({
      data: o.defects.slice(i, i + DEFECT_BATCH).map((d) => ({
        checkResultId: cr.id,
        type: d.type,
        key: (d.key ?? undefined) as Prisma.InputJsonValue | undefined,
        column: d.column,
        sourceValue: d.sourceValue,
        targetValue: d.targetValue,
        count: d.count,
        row: (d.row ?? undefined) as Prisma.InputJsonValue | undefined,
      })),
    });
  }
  await prisma.run.update({
    where: { id: runId },
    data: {
      checksPassed: { increment: o.status === 'PASS' ? 1 : 0 },
      checksFailed: { increment: o.status === 'FAIL' ? 1 : 0 },
      checksErrored: { increment: o.status === 'ERROR' ? 1 : 0 },
      defectsTotal: { increment: o.defectCount },
    },
  });
}

async function finalize(runId: string, startedAt: Date, statusReason: string | null): Promise<void> {
  const results = await prisma.checkResult.findMany({
    where: { runId },
    select: { status: true, defectCount: true },
  });
  const counts = {
    passed: results.filter((r) => r.status === 'PASS').length,
    failed: results.filter((r) => r.status === 'FAIL').length,
    errored: results.filter((r) => r.status === 'ERROR').length,
  };
  const finishedAt = new Date();
  await prisma.run.update({
    where: { id: runId },
    data: {
      status: statusReason ? 'ERROR' : runStatusFrom(counts),
      statusReason: statusReason ?? (results.length === 0 ? 'No enabled checks to run' : null),
      finishedAt,
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      checksPassed: counts.passed,
      checksFailed: counts.failed,
      checksErrored: counts.errored,
      defectsTotal: results.reduce((n, r) => n + r.defectCount, 0),
    },
  });
}

/**
 * Executes a RUNNING run (SPEC §8.1). Never throws: any failure ends as run status ERROR,
 * and connectors/tunnels are always closed.
 */
export async function executeRun(runId: string): Promise<void> {
  const log = logger.child({ runId });
  const run = await prisma.run.findUnique({
    where: { id: runId },
    include: { project: { include: { connections: true } } },
  });
  if (!run || run.status !== 'RUNNING') {
    log.warn({ status: run?.status }, 'run not found or not RUNNING; nothing to execute');
    return;
  }
  const projectLog = log.child({ projectId: run.projectId });
  const snapshot = run.snapshot as unknown as RunSnapshot;
  const checks: SnapshotCheck[] = snapshot.checks ?? [];
  const e = env();
  const lanes: Lane[] = [];
  let statusReason: string | null = null;
  projectLog.info({ trigger: run.trigger, checks: checks.length }, 'run started');

  try {
    const srcRec = run.project.connections.find((c) => c.role === 'SOURCE');
    const tgtRec = run.project.connections.find((c) => c.role === 'TARGET');
    if (!srcRec || !tgtRec) {
      statusReason = 'Project is missing its source or target connection';
      return;
    }
    if (checks.length === 0) return;

    const tag = `dvt:${run.projectId}:${run.id}`;
    let srcCfg: ConnectionConfig;
    let tgtCfg: ConnectionConfig;
    try {
      srcCfg = connectionFromRecord(srcRec, tag);
      tgtCfg = connectionFromRecord(tgtRec, tag);
    } catch {
      statusReason = 'A stored secret could not be decrypted (was DVT_ENCRYPTION_KEY changed?)';
      return;
    }

    const first = await openLane(srcCfg, tgtCfg);
    if (!first.ok) {
      statusReason = `Connection failed (${first.message})`;
      for (const check of checks) {
        await persistOutcome(run.id, {
          checkName: check.name,
          status: 'ERROR',
          errorSide: first.side,
          errorMessage: `connection failed: ${first.message}`,
          sourceRowCount: null,
          targetRowCount: null,
          sourceDurationMs: null,
          targetDurationMs: null,
          defectCount: 0,
          defects: [],
          defectSummary: null,
        });
      }
      return;
    }
    lanes.push(first.lane);
    // DVT_CHECK_CONCURRENCY > 1: one extra connection pair per lane (fewer if they cannot be opened).
    const wanted = Math.min(e.DVT_CHECK_CONCURRENCY, checks.length);
    while (lanes.length < wanted) {
      const extra = await openLane(srcCfg, tgtCfg);
      if (!extra.ok) {
        projectLog.warn(
          { lanes: lanes.length },
          'could not open an extra connection lane; continuing with fewer',
        );
        break;
      }
      lanes.push(extra.lane);
    }

    const opts = {
      sourceTimeoutMs: srcRec.queryTimeoutSec * 1000,
      targetTimeoutMs: tgtRec.queryTimeoutSec * 1000,
      maxRows: e.DVT_MAX_ROWS_PER_CHECK,
      maxDefects: e.DVT_MAX_DEFECTS_STORED_PER_CHECK,
    };
    let next = 0;
    await Promise.all(
      lanes.map(async (lane) => {
        while (next < checks.length) {
          const check = checks[next++];
          const outcome = await runCheck(check, lane.source.connector, lane.target.connector, opts);
          projectLog.debug(
            {
              checkName: check.name,
              status: outcome.status,
              defects: outcome.defectCount,
              sourceMs: outcome.sourceDurationMs,
              targetMs: outcome.targetDurationMs,
            },
            'check finished',
          );
          try {
            await persistOutcome(run.id, outcome);
          } catch (err) {
            projectLog.error({ checkName: check.name, err: msg(err) }, 'could not persist check result');
          }
        }
      }),
    );
  } catch (err) {
    statusReason = `Run failed: ${msg(err)}`;
    projectLog.error({ err: msg(err) }, 'run failed');
  } finally {
    await Promise.all(lanes.flatMap((l) => [l.source.release(), l.target.release()]));
    try {
      await finalize(run.id, run.startedAt, statusReason);
    } catch (err) {
      projectLog.error({ err: msg(err) }, 'could not finalize run');
    }
    const done = await prisma.run
      .findUnique({ where: { id: run.id }, select: { status: true, durationMs: true, defectsTotal: true } })
      .catch(() => null);
    projectLog.info(
      { status: done?.status, durationMs: done?.durationMs, defects: done?.defectsTotal },
      'run finished',
    );
  }
}
