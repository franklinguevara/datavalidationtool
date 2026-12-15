import 'server-only';
import { matchingRule } from './effective-status';
import { audit, SYSTEM_AUDIT } from '@/lib/repos/audit';
import type { Prisma } from '@/generated/prisma/client';
import { connectionFromRecord } from '@/lib/connections';
import { openConnector, type ConnectionConfig, type OpenConnector } from '@/lib/connectors';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { runCheck, type CheckOutcome, type Side } from './check-runner';
import type { RunSnapshot, SnapshotCheck } from './snapshot';
import { checkCounters, checkStatusFromTiers, runStatusFromChecks, type TierCheckStatus } from './status';
import { currentTierCounts } from './tier-counts';
import { detectPatterns } from '@/lib/rules/patterns';
import { requestSuggestionRefresh } from '@/lib/jobs/suggestions';
import { acquireSlot } from './connection-slots';
import { parseRuleSet, type RuleSet } from '@/lib/rules';
import { freshnessVerdict, nextFreshnessAttempt } from '@/lib/monitors/freshness';
import { bindWindow, usesWindow, type Engine, type TimeWindow } from '@/lib/windows';
import { enqueueRun } from '@/lib/jobs/enqueue';
import { startDownstream } from '@/lib/jobs/monitor-runs';
import { executeFlowRun } from './flow-run';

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
 * Defects matching an active acceptance rule are stored ACCEPTED with the rule's reason and count as
 * Expected; the check's status is its worst current tier, its raw status the worst tier as classified (D-122).
 */
async function persistOutcome(runId: string, o: CheckOutcome, rules: readonly Rule[] = [], ruleSetVersion: number | null = null): Promise<void> {
  const now = new Date();
  const ruleFor = o.defects.map((d) => (rules.length ? matchingRule(rules, o.checkName, d, now) : null));
  const defectsAccepted = ruleFor.filter(Boolean).length;
  // Current tier counts: raw counts with the defects accepted by acceptance rules counted as Expected.
  const tierCounts =
    o.status !== 'ERROR' && o.tierCounts
      ? currentTierCounts(o.tierCounts, o.defects.map((d, i) => ({ tier: d.tier ?? null, status: ruleFor[i] ? 'ACCEPTED' : 'OPEN' })))
      : null;
  const status = checkStatusFromTiers(tierCounts);
  const rawStatus = checkStatusFromTiers(tierCounts?.raw ?? null);
  const cr = await prisma.checkResult.create({
    data: {
      runId,
      checkName: o.checkName,
      status,
      rawStatus,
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
      tierCounts: (tierCounts ?? undefined) as Prisma.InputJsonValue | undefined,
      rowsCompared: o.rowsCompared ?? null,
      rowsIdentical: o.rowsIdentical ?? null,
      columnStats: (o.matchStats ?? undefined) as Prisma.InputJsonValue | undefined,
    },
    select: { id: true },
  });
  if (o.matchedKeys && o.matchStats?.matchedKeys) {
    const keyColumns = Object.keys(o.matchedKeys[0] ?? {});
    await prisma.checkMatchedKeys.create({
      data: {
        checkResultId: cr.id,
        keyColumns,
        keys: o.matchedKeys.map((k) => keyColumns.map((c) => k[c] ?? null)),
        truncated: o.matchStats.matchedKeys.truncated,
      },
    });
  }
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
        tier: d.tier ?? null,
        ruleName: d.ruleName ?? null,
        ruleSetVersion, // the version that classified it (also for unmatched_tier); null = no rule set
        patterns: d.tier === 'REVIEW' ? detectPatterns(d) : [], // §7.2, §9.2: why the values differ
      })),
    });
  }
  await prisma.run.update({
    where: { id: runId },
    data: {
      checksPassed: { increment: checkCounters([rawStatus]).passed },
      checksFailed: { increment: checkCounters([rawStatus]).failed },
      checksErrored: { increment: checkCounters([rawStatus]).errored },
      defectsTotal: { increment: o.defectCount },
    },
  });
}

/** MR §2.5: the freshness check never passed within maxWaitMinutes. No checks ran. */
async function finalizeNotReady(runId: string, startedAt: Date, detail: string, attempts: number, project: { buId: string; name: string }, trigger: string): Promise<void> {
  const finishedAt = new Date();
  const statusReason = `Data not ready after ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}: ${detail}`;
  await prisma.$transaction(async (tx) => {
    await tx.run.update({
      where: { id: runId },
      data: { status: 'NOT_READY', rawStatus: 'NOT_READY', statusReason, finishedAt, durationMs: finishedAt.getTime() - startedAt.getTime(), freshnessAttempts: attempts },
    });
    await audit(tx, { ...SYSTEM_AUDIT, action: 'run.notReady', buId: project.buId, target: { type: 'run', id: runId, label: project.name }, details: { trigger, attempts } });
    await audit(tx, { ...SYSTEM_AUDIT, action: 'run.completed', buId: project.buId, target: { type: 'run', id: runId, label: project.name }, details: { trigger, status: 'NOT_READY' } });
  });
}

/**
 * MR §2.5: runs the freshness queries (each holding a connection slot). 'ready' lets the checks run;
 * otherwise the detail says why not, or the problem that makes the run an ERROR.
 */
async function checkFreshness(
  f: NonNullable<NonNullable<RunSnapshot['monitor']>['freshness']>,
  lane: Lane,
  ctx: { window: TimeWindow | null; startedAt: Date; timezone: string; engines: { SOURCE: Engine; TARGET: Engine }; timeoutMs: { SOURCE: number; TARGET: number }; gate: (side: Side, checkName: string) => Promise<{ release(): Promise<void> | void }> },
): Promise<{ state: 'ready' } | { state: 'waiting'; detail: string } | { state: 'error'; message: string }> {
  const threshold = ctx.window?.end ?? ctx.startedAt;
  const sides: [Side, string | null][] = [['SOURCE', f.sourceSql], ['TARGET', f.targetSql]];
  for (const [side, sql] of sides) {
    if (!sql) continue;
    const label = side === 'SOURCE' ? 'source' : 'target';
    let bound: { sql: string; params: unknown[] };
    try {
      if (!ctx.window && usesWindow(sql)) return { state: 'error', message: `Freshness check (${label}) uses {{window_start}}/{{window_end}}, but this run has no window` };
      bound = ctx.window ? bindWindow(sql, ctx.engines[side], ctx.window, ctx.timezone) : { sql, params: [] };
    } catch (err) {
      return { state: 'error', message: `Freshness check (${label}): ${msg(err)}` };
    }
    const lease = await ctx.gate(side, 'Freshness check').catch((err: unknown) => err);
    if (lease instanceof Error) return { state: 'error', message: `Freshness check (${label}): ${lease.message}` };
    try {
      const conn = side === 'SOURCE' ? lane.source.connector : lane.target.connector;
      const result = await conn.query(bound.sql, { timeoutMs: ctx.timeoutMs[side], maxRows: 2, ...(bound.params.length ? { params: bound.params } : {}) });
      const v = freshnessVerdict(result, threshold, ctx.timezone);
      if (v.ready === 'invalid') return { state: 'error', message: `Freshness check (${label}): ${v.detail}` };
      if (!v.ready) return { state: 'waiting', detail: `${label}: ${v.detail}` };
    } catch (err) {
      return { state: 'error', message: `Freshness check (${label}) failed: ${msg(err)}` };
    } finally {
      await (lease as { release(): Promise<void> | void }).release();
    }
  }
  return { state: 'ready' };
}

async function finalize(
  runId: string,
  startedAt: Date,
  statusReason: string | null,
  project: { buId: string; name: string },
  trigger: string,
  ruleSetName: string | null,
): Promise<void> {
  const results = await prisma.checkResult.findMany({
    where: { runId },
    select: { status: true, rawStatus: true, defectCount: true },
  });
  // A3 (D-122): the raw status from the tiers as classified, the status from the current tiers
  // (acceptance rules applied). A run that failed as a whole is ERROR.
  const counts = checkCounters(results.map((r) => r.rawStatus as TierCheckStatus));
  const finishedAt = new Date();
  const rawStatus = statusReason ? 'ERROR' : runStatusFromChecks(results.map((r) => r.rawStatus as TierCheckStatus));
  const status = statusReason ? 'ERROR' : runStatusFromChecks(results.map((r) => r.status as TierCheckStatus));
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
        ruleSetName,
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
 * The project's rule set for this run (SPEC_MONITORS_AND_RULES §7.1). It is validated on save, so a
 * parse failure here is unexpected: log it and classify as if there were no rule set (A2: all REVIEW).
 */
function loadRuleSet(yaml: string | null, log: { warn: (o: object, m: string) => void }): RuleSet | null {
  if (!yaml?.trim()) return null;
  try {
    const r = parseRuleSet(yaml);
    if (r.ok) return r.ruleSet;
    log.warn({ errors: r.errors.length }, 'stored rule set does not parse; classifying without it');
  } catch (err) {
    log.warn({ err: msg(err) }, 'stored rule set could not be parsed; classifying without it');
  }
  return null;
}

/** The rule set YAML at the version recorded when the run was created (MR §2.2), else the current one. */
async function monitorRuleSetYaml(snapshot: RunSnapshot): Promise<string | null> {
  const rs = snapshot.ruleSet;
  if (!rs) return null;
  const version = await prisma.ruleSetVersion.findUnique({ where: { ruleSetId_version: { ruleSetId: rs.id, version: rs.version } }, select: { yaml: true } });
  if (version) return version.yaml;
  const current = await prisma.ruleSet.findUnique({ where: { id: rs.id }, select: { yaml: true } });
  return current?.yaml ?? null;
}

/**
 * Executes a RUNNING run (SPEC §8.1). Never throws: any failure ends as run status ERROR,
 * and connectors/tunnels are always closed.
 */
export async function executeRun(runId: string): Promise<void> {
  const log = logger.child({ runId });
  const run = await prisma.run.findUnique({
    where: { id: runId },
    include: { project: { select: { name: true, timezone: true, buId: true } }, monitor: { include: { sourceConnection: true, targetConnection: true, bridgeConnection: true } } },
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
  const ruleSet = loadRuleSet(run.monitorId ? await monitorRuleSetYaml(snapshot) : null, projectLog);
  const e = env();
  const timezone = run.monitor?.timezone ?? run.project.timezone;
  const label = run.monitor ? `${run.project.name} · ${run.monitor.name}` : run.project.name;
  let lane: Lane | null = null;
  let bridge: OpenConnector | null = null;
  let statusReason: string | null = null;
  /** Set when the run waits for its data (freshness retry queued): it stays RUNNING, nothing is finalized. */
  let deferred = false;
  let notReady: { detail: string; attempts: number } | null = null;
  projectLog.info({ trigger: run.trigger, checks: checks.length }, 'run started');

  try {
    // Every run is a monitor run since MR7 (D-134); a run without one cannot know its connections.
    if (!run.monitor) {
      statusReason = 'The run has no monitor to take its connections from';
      return;
    }
    const srcRec = run.monitor.sourceConnection;
    const tgtRec = run.monitor.targetConnection;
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
    // Every query holds a slot on its connection (SPEC_MONITORS_AND_RULES §3, D-117).
    const gate = (side: 'SOURCE' | 'TARGET', checkName: string) =>
      acquireSlot(side === 'SOURCE' ? srcRec.id : tgtRec.id, { label, runId: run.id, checkName });
    // Monitor runs bind the window stored on the run (MR §2.4).
    const window: TimeWindow | null = run.windowStart && run.windowEnd ? { start: run.windowStart, end: run.windowEnd } : null;

    const freshness = snapshot.monitor?.freshness;
    if (freshness) {
      const attempts = run.freshnessAttempts + 1;
      const f = await checkFreshness(freshness, lane, {
        window,
        startedAt: run.startedAt,
        timezone,
        engines: { SOURCE: srcRec.engine as Engine, TARGET: tgtRec.engine as Engine },
        timeoutMs: { SOURCE: srcRec.queryTimeoutSec * 1000, TARGET: tgtRec.queryTimeoutSec * 1000 },
        gate,
      });
      if (f.state === 'error') {
        statusReason = f.message;
        return;
      }
      if (f.state === 'waiting') {
        const next = nextFreshnessAttempt(run.startedAt, new Date(), freshness);
        if (!next) {
          notReady = { detail: f.detail, attempts };
          return;
        }
        await prisma.run.update({ where: { id: run.id }, data: { freshnessAttempts: attempts, statusReason: `Waiting for data (attempt ${attempts}): ${f.detail}` } });
        deferred = await enqueueRun(run.id, next);
        projectLog.info({ attempts, next: next.toISOString(), detail: f.detail }, 'data not ready; freshness check retries later');
        return;
      }
      await prisma.run.update({ where: { id: run.id }, data: { freshnessAttempts: attempts, freshnessReadyAt: new Date(), statusReason: null } });
    }

    // Flow monitors (SPEC_FLOW_HEALTH §4.1): key map, stage checks and the flow engine.
    const flow = snapshot.flow;
    if (flow && window) {
      const bridgeRec = run.monitor.bridgeConnection;
      if (bridgeRec) {
        try {
          bridge = await openConnector(connectionFromRecord(bridgeRec, tag));
        } catch (err) {
          statusReason = `Connection failed (bridge: ${msg(err)})`;
          return;
        }
      }
      const r = await executeFlowRun({
        runId: run.id,
        projectId: run.projectId,
        monitorId: run.monitor.id,
        buId: run.project.buId,
        label,
        now: window.end,
        window,
        flow: flow.definition,
        flowVersion: flow.version,
        checks,
        connectors: { SOURCE: lane.source.connector, TARGET: lane.target.connector, BRIDGE: bridge?.connector ?? null },
        engines: { SOURCE: srcRec.engine as Engine, TARGET: tgtRec.engine as Engine, BRIDGE: bridgeRec?.engine as Engine | undefined },
        timeoutsMs: { SOURCE: srcRec.queryTimeoutSec * 1000, TARGET: tgtRec.queryTimeoutSec * 1000, BRIDGE: (bridgeRec?.queryTimeoutSec ?? 0) * 1000 },
        timezone,
        ruleSet,
        maxRows: e.DVT_MAX_ROWS_PER_CHECK,
        maxDefects: e.DVT_MAX_DEFECTS_STORED_PER_CHECK,
        gate: (connection, checkName) => acquireSlot(connection === 'SOURCE' ? srcRec.id : connection === 'TARGET' ? tgtRec.id : bridgeRec!.id, { label, runId: run.id, checkName }),
        persistOutcome: async (o) => {
          try {
            await persistOutcome(run.id, o, rules, snapshot.ruleSet?.version ?? null);
          } catch (err) {
            projectLog.error({ checkName: o.checkName, err: msg(err) }, 'could not persist check result');
          }
        },
        log: projectLog,
      });
      statusReason = r.statusReason;
      return;
    }

    const opts = {
      sourceTimeoutMs: srcRec.queryTimeoutSec * 1000,
      targetTimeoutMs: tgtRec.queryTimeoutSec * 1000,
      maxRows: e.DVT_MAX_ROWS_PER_CHECK,
      maxDefects: e.DVT_MAX_DEFECTS_STORED_PER_CHECK,
      ruleSet,
      // {{window_start}}/{{window_end}} bind per side's engine (SPEC_MONITORS_AND_RULES §2.4).
      window,
      timezone,
      sourceEngine: srcRec.engine,
      targetEngine: tgtRec.engine,
      gate,
      keepMatchedKeys: snapshot.monitor?.keepMatchedKeys ?? false,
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
        await persistOutcome(run.id, outcome, rules, snapshot.ruleSet?.version ?? null);
      } catch (err) {
        projectLog.error({ checkName: check.name, err: msg(err) }, 'could not persist check result');
      }
    }
  } catch (err) {
    statusReason = `Run failed: ${msg(err)}`;
    projectLog.error({ err: msg(err) }, 'run failed');
  } finally {
    if (lane) await Promise.all([lane.source.release(), lane.target.release()]);
    if (bridge) await bridge.release().catch(() => undefined);
    // A run waiting for its data (freshness retry queued) stays RUNNING: nothing to finalize yet.
    if (!deferred) {
      try {
        const auditTarget = { buId: run.project.buId, name: label };
        if (notReady) await finalizeNotReady(run.id, run.startedAt, notReady.detail, notReady.attempts, auditTarget, run.trigger);
        else await finalize(run.id, run.startedAt, statusReason, auditTarget, run.trigger, ruleSet ? ruleSet.name || null : null); // name defaults to "" in the engine
      } catch (err) {
        projectLog.error({ err: msg(err) }, 'could not finalize run');
      }
      if (run.monitorId) await startDownstream(run.id);
      // MR §9.3: new Review differences change the suggestions' impact preview. Only projects with decisions.
      if (!notReady && (await prisma.analystDecision.count({ where: { projectId: run.projectId } }).catch(() => 0)) > 0) {
        await requestSuggestionRefresh(run.projectId);
      }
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
