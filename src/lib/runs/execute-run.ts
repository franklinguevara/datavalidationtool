import 'server-only';
import { effectiveCheckStatus, effectiveRunStatus, matchingRule } from './effective-status';
import { audit, SYSTEM_AUDIT } from '@/lib/repos/audit';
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

/** The run's only two connections: one to each database (see docs/decisions.md D-026). */
interface Lane {
  source: OpenConnector;
  target: OpenConnector;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Opens the SOURCE and TARGET connections in parallel; on failure closes whatever opened (SPEC §8.1). */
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

type Rule = Awaited<ReturnType<typeof loadRules>>[number];

/** Enabled acceptance rules of the project, oldest first (P2 §5.2: applied to new runs). */
function loadRules(projectId: string) {
  return prisma.acceptanceRule.findMany({ where: { projectId, enabled: true }, orderBy: { createdAt: 'asc' } });
}

/**
 * Persists one check result and its (capped) defects immediately, so the report fills in live.
 * Defects matching an active acceptance rule are stored ACCEPTED with the rule's reason; the check's
 * effective status follows (P2 §5.2).
 */
async function persistOutcome(runId: string, o: CheckOutcome, rules: readonly Rule[] = []): Promise<void> {
  const now = new Date();
  const ruleFor = o.defects.map((d) => (rules.length ? matchingRule(rules, o.checkName, d, now) : null));
  const defectsAccepted = ruleFor.filter(Boolean).length;
  const status = effectiveCheckStatus({ rawStatus: o.status, defectCount: o.defectCount, defectsStored: o.defects.length, defectsAccepted });
  const cr = await prisma.checkResult.create({
    data: {
      runId,
      checkName: o.checkName,
      status,
      rawStatus: o.status,
      defectsAccepted,
      errorSide: o.errorSide,
      errorMessage: o.errorMessage,
      sourceRowCount: o.sourceRowCount,
      targetRowCount: o.targetRowCount,
      sourceDurationMs: o.sourceDurationMs,
      targetDurationMs: o.targetDurationMs,
      defectCount: o.defectCount,
      defectsStored: o.defects.length,
      defectSummary: (o.defectSummary ?? undefined) as Prisma.InputJsonValue | undefined,
      sourceColumns: o.sourceColumns ?? [],
      targetColumns: o.targetColumns ?? [],
    },
    select: { id: true },
  });
  for (let i = 0; i < o.defects.length; i += DEFECT_BATCH) {
    await prisma.defect.createMany({
      data: o.defects.slice(i, i + DEFECT_BATCH).map((d, j) => ({
        checkResultId: cr.id,
        ...(ruleFor[i + j]
          ? { status: 'ACCEPTED' as const, acceptedByRuleId: ruleFor[i + j]!.id, acceptedAt: now, acceptanceReason: ruleFor[i + j]!.reason }
          : {}),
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

async function finalize(
  runId: string,
  startedAt: Date,
  statusReason: string | null,
  project: { buId: string; name: string },
  trigger: string,
): Promise<void> {
  const results = await prisma.checkResult.findMany({
    where: { runId },
    select: { status: true, rawStatus: true, defectCount: true },
  });
  // Counters and the raw status come from what the checks found; the effective status applies acceptance rules.
  const counts = {
    passed: results.filter((r) => r.rawStatus === 'PASS').length,
    failed: results.filter((r) => r.rawStatus === 'FAIL').length,
    errored: results.filter((r) => r.rawStatus === 'ERROR').length,
  };
  const finishedAt = new Date();
  const rawStatus = statusReason ? 'ERROR' : runStatusFrom(counts);
  const status = effectiveRunStatus(rawStatus, results.map((r) => r.status));
  const defectsTotal = results.reduce((n, r) => n + r.defectCount, 0);
  await prisma.$transaction(async (tx) => {
    await tx.run.update({
      where: { id: runId },
      data: {
        status,
        rawStatus,
        statusReason: statusReason ?? (results.length === 0 ? 'No enabled checks to run' : null),
        finishedAt,
        durationMs: finishedAt.getTime() - startedAt.getTime(),
        checksPassed: counts.passed,
        checksFailed: counts.failed,
        checksErrored: counts.errored,
        defectsTotal,
      },
    });
    // P2 §6 run.completed (system actor). No status reason: it can carry driver error text.
    await audit(tx, {
      ...SYSTEM_AUDIT,
      action: 'run.completed',
      buId: project.buId,
      target: { type: 'run', id: runId, label: project.name },
      details: {
        trigger,
        status,
        rawStatus,
        checksPassed: counts.passed,
        checksFailed: counts.failed,
        checksErrored: counts.errored,
        defectsTotal,
      },
    });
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
  const rules = await loadRules(run.projectId).catch((err) => {
    log.error({ err: msg(err) }, 'could not load acceptance rules; defects stay open');
    return [];
  });
  const e = env();
  let lane: Lane | null = null;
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

    // Exactly one connection (and at most one tunnel) per database for the whole run.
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
    lane = first.lane;

    const opts = {
      sourceTimeoutMs: srcRec.queryTimeoutSec * 1000,
      targetTimeoutMs: tgtRec.queryTimeoutSec * 1000,
      maxRows: e.DVT_MAX_ROWS_PER_CHECK,
      maxDefects: e.DVT_MAX_DEFECTS_STORED_PER_CHECK,
    };
    // Checks run one after another; within a check, the source and target queries run in parallel.
    for (const check of checks) {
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
        await persistOutcome(run.id, outcome, rules);
      } catch (err) {
        projectLog.error({ checkName: check.name, err: msg(err) }, 'could not persist check result');
      }
    }
  } catch (err) {
    statusReason = `Run failed: ${msg(err)}`;
    projectLog.error({ err: msg(err) }, 'run failed');
  } finally {
    if (lane) await Promise.all([lane.source.release(), lane.target.release()]);
    try {
      await finalize(run.id, run.startedAt, statusReason, run.project, run.trigger);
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
