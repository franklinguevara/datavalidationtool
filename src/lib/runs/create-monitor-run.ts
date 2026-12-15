import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { actorFields, audit, SYSTEM_AUDIT, type AuditCtx } from '@/lib/repos/audit';
import { customWindowProblem, monitorWindow, type ScheduleType, type TimeWindow, type WindowConfig, type WindowMode } from '@/lib/windows';
import type { FreshnessConfig } from '@/lib/validation/monitor';
import { sha256 } from './evidence';
import { snapshotCheck, snapshotConnection, type RunSnapshot, type SnapshotMonitor } from './snapshot';
import type { FlowDefinition } from '@/lib/flows/types';
import { blockingPairingProblem, pairStoredFiles } from '@/lib/projects/pairing';

/** The status reason of a SKIPPED run (SPEC §7.2 overlap protection). */
export const OVERLAP_REASON = 'previous run still in progress';

export type MonitorRunTrigger = 'MANUAL' | 'SCHEDULED' | 'CHAINED';

export interface MonitorRunOptions {
  trigger: MonitorRunTrigger;
  /** 'skip' (schedule, chain): record a SKIPPED run when busy. 'reject' (Run now): create nothing (API → 409). */
  onBusy: 'skip' | 'reject';
  by?: AuditCtx;
  /** Run now on a check row: only these checks (each must be selected in the monitor). */
  checks?: string[];
  /** Run now → Custom window (MR §2.4 "rerun a range"). */
  window?: TimeWindow;
  /** Chained runs (MR §2.3): the upstream run and its window, inherited when the monitor has no window of its own. */
  upstream?: { runId: string; window: TimeWindow | null };
  /** The instant the monitor's window is taken at (tests; defaults to now). */
  at?: Date;
}

export type MonitorRunResult =
  | { status: 'RUNNING'; runId: string }
  | { status: 'SKIPPED'; runId: string }
  | { status: 'BUSY'; runningRunId: string }
  | { status: 'INVALID'; message: string; runId?: string }
  | { status: 'NOT_FOUND' };

const monitorInclude = {
  project: { select: { id: true, buId: true, name: true } },
  sourceConnection: true,
  targetConnection: true,
  querySet: { include: { checks: { orderBy: [{ sortOrder: 'asc' as const }, { name: 'asc' as const }] } } },
  ruleSet: { select: { id: true, name: true, version: true } },
  bridgeConnection: true,
  flowDefinition: { select: { id: true, name: true, version: true, parsed: true } },
} satisfies Prisma.MonitorInclude;

type LoadedMonitor = Prisma.MonitorGetPayload<{ include: typeof monitorInclude }>;

/** The checks a run of this monitor executes, in query-set order; a problem when there are none (D-131). */
function selectChecks(m: LoadedMonitor, subset: string[] | undefined): { checks: LoadedMonitor['querySet']['checks']; problem: string | null } {
  const sel = m.checkSelection;
  // ALL = every check of the set except those marked `-- @disabled` (SPEC §5.2); a named check runs even if marked.
  const selected = Array.isArray(sel) ? m.querySet.checks.filter((c) => (sel as unknown[]).includes(c.name)) : m.querySet.checks.filter((c) => !c.disabled);
  if (!subset) return { checks: selected, problem: selected.length ? null : 'The monitor has no checks to run' };
  const names = new Set(selected.map((c) => c.name));
  const outside = subset.filter((n) => !names.has(n));
  if (outside.length) return { checks: [], problem: `Not selected in this monitor: ${outside.join(', ')}` };
  return { checks: selected.filter((c) => subset.includes(c.name)), problem: null };
}

function pickWindow(m: LoadedMonitor, o: MonitorRunOptions, at: Date): { window: TimeWindow | null; source: SnapshotMonitor['windowSource']; problem: string | null } {
  const flow = m.flowDefinition?.parsed as FlowDefinition | undefined;
  if (flow) {
    // FH §2.3: a flow monitor looks back track_for from now (a custom window: from its end).
    const end = o.window?.end ?? at;
    const problem = o.window ? customWindowProblem(o.window, at) : null;
    return { window: { start: new Date(end.getTime() - flow.trackForMinutes * 60_000), end }, source: o.window ? 'custom' : 'monitor', problem };
  }
  if (o.window) {
    const problem = customWindowProblem(o.window, at);
    return { window: o.window, source: 'custom', problem };
  }
  if (o.upstream && m.windowMode === 'NONE') {
    return { window: o.upstream.window, source: o.upstream.window ? 'upstream' : 'none', problem: null };
  }
  try {
    const w = monitorWindow(
      {
        windowMode: m.windowMode as WindowMode,
        windowConfig: (m.windowConfig as WindowConfig | null) ?? null,
        scheduleType: m.scheduleType as ScheduleType,
        cronExpressions: m.cronExpressions,
        timezone: m.timezone,
      },
      at,
    );
    return { window: w, source: w ? 'monitor' : 'none', problem: null };
  } catch (err) {
    return { window: null, source: 'none', problem: `The monitor's window settings are invalid: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Creates a monitor run with per-monitor overlap protection (MR §2.2). A per-monitor advisory lock
 * serializes concurrent callers (several ECS tasks, a schedule tick racing Run now or a chain).
 */
export async function createMonitorRun(monitorId: string, o: MonitorRunOptions): Promise<MonitorRunResult> {
  const by = o.by ?? SYSTEM_AUDIT;
  const e = env();
  const triggeredByUserId = actorFields(by.actor).actorUserId;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dvt-monitor-run:${monitorId}`}))`;
    const m = await tx.monitor.findUnique({ where: { id: monitorId }, include: monitorInclude });
    if (!m) return { status: 'NOT_FOUND' } as const;
    const label = `${m.project.name} · ${m.name}`;
    const now = new Date();
    const at = o.at ?? now;

    const running = await tx.run.findFirst({ where: { monitorId, status: 'RUNNING' }, select: { id: true } });
    if (running && o.onBusy === 'reject') return { status: 'BUSY', runningRunId: running.id } as const;

    // The query set's files must parse and pair (SPEC §5.3), as before monitors.
    const pairing = blockingPairingProblem(pairStoredFiles(m.querySet.sourceFile, m.querySet.targetFile));
    const pairingProblem = pairing ? `Checks cannot run until the queries files are fixed: ${pairing}` : null;
    const { checks, problem: checkProblem } = selectChecks(m, o.checks);
    const { window, source, problem: windowProblem } = pickWindow(m, o, at);
    const flowProblem = m.flowDefinition && o.checks ? 'A flow monitor runs all its checks: run the whole monitor' : null;
    const problem = pairingProblem ?? checkProblem ?? flowProblem ?? windowProblem;
    if (problem && o.onBusy === 'reject') return { status: 'INVALID', message: problem } as const;

    const freshness = (m.freshnessConfig as FreshnessConfig | null) ?? null;
    const snapshot: RunSnapshot = {
      project: { name: m.project.name, timezone: m.timezone },
      // The connection's display label (renamed in the form without touching its name), and the query set's
      // file on each side as the checks file (no target file = the source file on both sides, SPEC §5).
      source: snapshotConnection({ ...m.sourceConnection, sqlFileName: m.querySet.sourceFileName, sqlFileContent: m.querySet.sourceFile, sqlUploadedAt: m.querySet.updatedAt }),
      target: snapshotConnection({
        ...m.targetConnection,
        sqlFileName: m.querySet.targetFile ? m.querySet.targetFileName : m.querySet.sourceFileName,
        sqlFileContent: m.querySet.targetFile ?? m.querySet.sourceFile,
        sqlUploadedAt: m.querySet.updatedAt,
      }),
      checks: checks.map(snapshotCheck),
      limits: { maxRowsPerCheck: e.DVT_MAX_ROWS_PER_CHECK, maxDefectsStoredPerCheck: e.DVT_MAX_DEFECTS_STORED_PER_CHECK },
      window: window ? { start: window.start.toISOString(), end: window.end.toISOString() } : null,
      monitor: {
        id: m.id,
        name: m.name,
        trigger: o.trigger,
        windowMode: m.windowMode,
        windowConfig: (m.windowConfig as WindowConfig | null) ?? null,
        windowSource: source,
        checksSubset: o.checks ?? null,
        freshness: freshness
          ? { sourceSql: freshness.sourceSql ?? null, targetSql: freshness.targetSql ?? null, retryEveryMinutes: freshness.retryEveryMinutes, maxWaitMinutes: freshness.maxWaitMinutes }
          : null,
        upstreamRunId: o.upstream?.runId ?? null,
        keepMatchedKeys: m.keepMatchedKeys,
      },
      querySet: {
        id: m.querySet.id,
        name: m.querySet.name,
        version: m.querySet.version,
        sourceFileSha256: sha256(m.querySet.sourceFile),
        targetFileSha256: m.querySet.targetFile ? sha256(m.querySet.targetFile) : null,
      },
      ruleSet: m.ruleSet ? { id: m.ruleSet.id, name: m.ruleSet.name, version: m.ruleSet.version } : null,
      flow: m.flowDefinition
        ? {
            definitionId: m.flowDefinition.id,
            name: m.flowDefinition.name,
            version: m.flowDefinition.version,
            definition: m.flowDefinition.parsed as unknown as FlowDefinition,
            bridge: m.bridgeConnection ? snapshotConnection({ ...m.bridgeConnection, sqlFileName: null, sqlFileContent: null, sqlUploadedAt: null }) : null,
          }
        : null,
    };
    const base = {
      projectId: m.project.id,
      monitorId,
      trigger: o.trigger,
      startedAt: now,
      windowStart: window?.start ?? null,
      windowEnd: window?.end ?? null,
      querySetVersion: m.querySet.version,
      ruleSetVersion: m.ruleSet?.version ?? null,
      upstreamRunId: o.upstream?.runId ?? null,
      snapshot: snapshot as unknown as Prisma.InputJsonValue,
    };
    const details = {
      monitorId,
      monitor: m.name,
      trigger: o.trigger,
      window: snapshot.window ?? null,
      upstreamRunId: o.upstream?.runId ?? null,
    } as Prisma.InputJsonValue;

    if (problem && !running) {
      // Scheduled or chained: record why nothing ran.
      const run = await tx.run.create({
        data: { ...base, status: 'ERROR', rawStatus: 'ERROR', statusReason: problem, finishedAt: now, durationMs: 0 },
        select: { id: true },
      });
      await audit(tx, { ...by, action: 'run.completed', buId: m.project.buId, target: { type: 'run', id: run.id, label }, details: { ...(details as object), status: 'ERROR', reason: problem } });
      return { status: 'INVALID', message: problem, runId: run.id } as const;
    }
    if (running) {
      const run = await tx.run.create({
        data: { ...base, status: 'SKIPPED', rawStatus: 'SKIPPED', statusReason: OVERLAP_REASON, finishedAt: now, durationMs: 0 },
        select: { id: true },
      });
      await audit(tx, { ...by, action: 'run.completed', buId: m.project.buId, target: { type: 'run', id: run.id, label }, details: { ...(details as object), status: 'SKIPPED', reason: OVERLAP_REASON } });
      return { status: 'SKIPPED', runId: run.id } as const;
    }
    const run = await tx.run.create({
      data: { ...base, status: 'RUNNING', rawStatus: 'RUNNING', triggeredByUserId, checksTotal: checks.length },
      select: { id: true },
    });
    // P2 §6 run.started, with the monitor (MR §0.3 monitor.runStarted, D-120).
    await audit(tx, { ...by, action: 'run.started', buId: m.project.buId, target: { type: 'run', id: run.id, label }, details: { ...(details as object), checks: checks.length } });
    return { status: 'RUNNING', runId: run.id } as const;
  });
}
