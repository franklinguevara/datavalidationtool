import 'server-only';
import { prisma } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { syncMonitorSchedules } from '@/lib/jobs/schedules';
import { validateMonitor, type MonitorIssue } from '@/lib/monitors/validate';
import { ServiceError } from '@/lib/projects/errors';
import { parseRuleSet } from '@/lib/rules';
import { describeSchedule, nextRunTimes, toCronExpressions, type ScheduleConfig } from '@/lib/schedule';
import type { MonitorInput } from '@/lib/validation/monitor';
import { monitorWindow, usesWindow, type ScheduleType, type WindowConfig, type WindowMode } from '@/lib/windows';
import { readTierCounts as readStoredTierCounts } from '@/lib/runs/tier-counts';
import { audit, type AuditCtx } from './audit';
import type { MonitorScope, ProjectScope } from './scope';

/**
 * Read helpers for the monitors model (SPEC_MONITORS_AND_RULES §1, §11). Callers have already resolved
 * the project from the database and checked the permission (`monitorScope`, `projectScope` …), so every
 * helper takes a project or record id that is known to be in reach. Connection selects name every
 * column: encrypted secrets are never read here (SPEC §9).
 */

const CONNECTION_SUMMARY = {
  id: true,
  name: true,
  label: true,
  engine: true,
  connectionType: true,
  host: true,
  port: true,
  database: true,
  sfAccount: true,
  maxConcurrentQueries: true,
  lastTestedAt: true,
  lastTestOk: true,
  lastTestMessage: true,
} as const;

/** Connections of a project with "used by N monitors" (MR §12.2 Connections tab). */
export async function listConnections(projectId: string) {
  const rows = await prisma.connection.findMany({
    where: { projectId },
    orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
    select: { ...CONNECTION_SUMMARY, _count: { select: { sourceOfMonitors: true, targetOfMonitors: true, bridgeOfMonitors: true } } },
  });
  return rows.map(({ _count, ...c }) => ({ ...c, usedByMonitors: _count.sourceOfMonitors + _count.targetOfMonitors + _count.bridgeOfMonitors }));
}

/** Query sets of a project, without file contents (MR §12.2 Query sets tab). */
export async function listQuerySets(projectId: string) {
  const rows = await prisma.querySet.findMany({
    where: { projectId },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      description: true,
      sourceFileName: true,
      targetFileName: true,
      version: true,
      updatedAt: true,
      _count: { select: { checks: true, monitors: true } },
    },
  });
  return rows.map(({ _count, ...q }) => ({ ...q, checks: _count.checks, usedByMonitors: _count.monitors }));
}

/** Rule sets of a project, without YAML (MR §12.2 Rule sets tab). */
export async function listRuleSets(projectId: string) {
  const rows = await prisma.ruleSet.findMany({
    where: { projectId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, description: true, version: true, parsed: true, updatedAt: true, _count: { select: { monitors: true } } },
  });
  return rows.map(({ _count, parsed, ...r }) => ({
    ...r,
    rules: Array.isArray((parsed as { rules?: unknown[] } | null)?.rules) ? (parsed as { rules: unknown[] }).rules.length : 0,
    usedByMonitors: _count.monitors,
  }));
}

const MONITOR_SUMMARY = {
  id: true,
  name: true,
  description: true,
  enabled: true,
  checkSelection: true,
  scheduleType: true,
  scheduleConfig: true,
  cronExpressions: true,
  timezone: true,
  windowMode: true,
  windowConfig: true,
  keepMatchedKeys: true,
  sourceConnection: { select: { id: true, name: true, engine: true } },
  targetConnection: { select: { id: true, name: true, engine: true } },
  querySet: { select: { id: true, name: true, version: true } },
  ruleSet: { select: { id: true, name: true, version: true } },
  bridgeConnection: { select: { id: true, name: true, engine: true } },
  flowDefinition: { select: { id: true, name: true, version: true } },
} as const;

/** Monitors of a project with their latest run (MR §12.2 Monitors board). */
export async function listMonitors(projectId: string) {
  return prisma.monitor.findMany({
    where: { projectId },
    orderBy: { name: 'asc' },
    select: {
      ...MONITOR_SUMMARY,
      runs: {
        where: { deletedAt: null },
        orderBy: { startedAt: 'desc' },
        take: 1,
        select: { id: true, status: true, startedAt: true, finishedAt: true, windowStart: true, windowEnd: true },
      },
    },
  });
}

/** One monitor with its links (MR §12.4); null when it does not exist. */
export async function getMonitor(monitorId: string) {
  return prisma.monitor.findUnique({
    where: { id: monitorId },
    select: {
      ...MONITOR_SUMMARY,
      projectId: true,
      freshnessConfig: true,
      upstream: { select: { condition: true, upstream: { select: { id: true, name: true } } } },
      downstream: { select: { condition: true, downstream: { select: { id: true, name: true } } } },
    },
  });
}

// ── Commands (MR §2, §13) ───────────────────────────────────────────────────

type Tx = Prisma.TransactionClient;

async function validationContext(tx: Tx, projectId: string, m: MonitorInput, monitorId: string | null) {
  const [connections, querySet, ruleSet, monitors, edges, project, flow] = await Promise.all([
    tx.connection.findMany({ where: { projectId }, select: { id: true, engine: true } }),
    tx.querySet.findFirst({
      where: { id: m.querySetId, projectId },
      select: { id: true, firstUsedEngines: true, checks: { select: { name: true, sourceSql: true, targetSql: true, disabled: true } } },
    }),
    m.ruleSetId ? tx.ruleSet.findFirst({ where: { id: m.ruleSetId, projectId }, select: { id: true, yaml: true } }) : null,
    tx.monitor.findMany({ where: { projectId, ...(monitorId ? { id: { not: monitorId } } : {}) }, select: { id: true, name: true } }),
    tx.monitorLink.findMany({ where: { downstream: { projectId } }, select: { upstreamId: true, downstreamId: true } }),
    tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { type: true } }),
    m.flowDefinitionId ? tx.flowDefinition.findFirst({ where: { id: m.flowDefinitionId, projectId }, select: { id: true, yaml: true } }) : null,
  ]);
  return {
    monitorId,
    connections,
    querySet: querySet ? { id: querySet.id, checks: querySet.checks, firstUsedEngines: (querySet.firstUsedEngines as { source?: string; target?: string } | null) ?? null } : null,
    ruleSet: ruleSet ? { id: ruleSet.id, parses: parseRuleSet(ruleSet.yaml).ok } : null,
    monitors,
    edges,
    maxDepth: env().DVT_MAX_CHAIN_DEPTH,
    projectType: project.type,
    flow,
  };
}

function columns(m: MonitorInput) {
  const window: WindowConfig | null =
    m.window.mode === 'NONE' ? null : m.window.mode === 'ROLLING' ? { rollingMinutes: m.window.rollingMinutes, lagMinutes: m.window.lagMinutes } : { lagMinutes: m.window.lagMinutes };
  return {
    name: m.name,
    description: m.description ?? null,
    sourceConnectionId: m.sourceConnectionId,
    targetConnectionId: m.targetConnectionId,
    querySetId: m.querySetId,
    checkSelection: m.checkSelection as Prisma.InputJsonValue,
    ruleSetId: m.ruleSetId ?? null,
    enabled: m.enabled,
    scheduleType: m.schedule.type,
    scheduleConfig: m.schedule as unknown as Prisma.InputJsonValue,
    cronExpressions: toCronExpressions(m.schedule as ScheduleConfig),
    timezone: m.timezone,
    windowMode: m.window.mode,
    windowConfig: (window ?? undefined) as Prisma.InputJsonValue | undefined,
    freshnessConfig: (m.freshness ?? undefined) as Prisma.InputJsonValue | undefined,
    keepMatchedKeys: m.keepMatchedKeys,
    bridgeConnectionId: m.flowDefinitionId ? (m.bridgeConnectionId ?? null) : null,
    flowDefinitionId: m.flowDefinitionId ?? null,
  };
}

function throwIfInvalid(errors: MonitorIssue[]): void {
  if (errors.length) throw new ServiceError(400, 'MONITOR_INVALID', errors[0]!.message, errors);
}

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

async function rememberEngines(tx: Tx, querySetId: string, sourceConnectionId: string, targetConnectionId: string): Promise<void> {
  const qs = await tx.querySet.findUniqueOrThrow({ where: { id: querySetId }, select: { firstUsedEngines: true } });
  if (qs.firstUsedEngines) return;
  const [s, t] = await Promise.all([
    tx.connection.findUniqueOrThrow({ where: { id: sourceConnectionId }, select: { engine: true } }),
    tx.connection.findUniqueOrThrow({ where: { id: targetConnectionId }, select: { engine: true } }),
  ]);
  await tx.querySet.update({ where: { id: querySetId }, data: { firstUsedEngines: { source: s.engine, target: t.engine } } });
}

async function syncSchedulesSafely(monitorId: string): Promise<void> {
  try {
    await syncMonitorSchedules(monitorId);
  } catch (err) {
    logger.error({ monitorId, err: err instanceof Error ? err.message : String(err) }, 'monitor schedule sync failed');
  }
}

/** `POST /api/projects/:id/monitors` (`monitor:create`): validated (MR §2.6), audited, scheduled. */
export async function createMonitor(scope: ProjectScope, m: MonitorInput, by: AuditCtx): Promise<{ id: string; warnings: MonitorIssue[] }> {
  let warnings: MonitorIssue[] = [];
  let id = '';
  try {
    await prisma.$transaction(async (tx) => {
      const v = validateMonitor(m, await validationContext(tx, scope.projectId, m, null));
      throwIfInvalid(v.errors);
      warnings = v.warnings;
      const row = await tx.monitor.create({ data: { projectId: scope.projectId, ...columns(m) }, select: { id: true } });
      id = row.id;
      if (m.upstream.length) await tx.monitorLink.createMany({ data: m.upstream.map((u) => ({ upstreamId: u.monitorId, downstreamId: id, condition: u.condition })) });
      await rememberEngines(tx, m.querySetId, m.sourceConnectionId, m.targetConnectionId);
      await audit(tx, { ...by, action: 'monitor.created', buId: scope.buId, target: { type: 'monitor', id, label: m.name }, details: { projectId: scope.projectId, schedule: m.schedule.type, window: m.window.mode, upstream: m.upstream.length } });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ServiceError(409, 'MONITOR_NAME_TAKEN', 'A monitor with this name already exists in the project');
    throw e;
  }
  await syncSchedulesSafely(id);
  return { id, warnings };
}

/** `PUT /api/monitors/:id` (`monitor:update`). An edit here detaches the Default monitor from the project form (D-119). */
export async function updateMonitor(scope: MonitorScope, m: MonitorInput, by: AuditCtx): Promise<{ warnings: MonitorIssue[] }> {
  let warnings: MonitorIssue[] = [];
  try {
    await prisma.$transaction(async (tx) => {
      const before = await tx.monitor.findUniqueOrThrow({ where: { id: scope.monitorId } });
      const v = validateMonitor(m, await validationContext(tx, scope.projectId, m, scope.monitorId));
      throwIfInvalid(v.errors);
      warnings = v.warnings;
      const data = columns(m);
      await tx.monitor.update({ where: { id: scope.monitorId }, data });
      await tx.monitorLink.deleteMany({ where: { downstreamId: scope.monitorId } });
      if (m.upstream.length) await tx.monitorLink.createMany({ data: m.upstream.map((u) => ({ upstreamId: u.monitorId, downstreamId: scope.monitorId, condition: u.condition })) });
      await rememberEngines(tx, m.querySetId, m.sourceConnectionId, m.targetConnectionId);
      const changed = (Object.keys(data) as (keyof typeof data)[]).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(data[k] ?? null));
      const target = { type: 'monitor', id: scope.monitorId, label: m.name };
      if (before.enabled !== m.enabled) await audit(tx, { ...by, action: m.enabled ? 'monitor.enabled' : 'monitor.disabled', buId: scope.buId, target });
      const rest = changed.filter((k) => k !== 'enabled');
      if (rest.length) await audit(tx, { ...by, action: 'monitor.updated', buId: scope.buId, target, details: { changed: rest, upstream: m.upstream.length } });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ServiceError(409, 'MONITOR_NAME_TAKEN', 'A monitor with this name already exists in the project');
    throw e;
  }
  await syncSchedulesSafely(scope.monitorId);
  return { warnings };
}

/**
 * `DELETE /api/monitors/:id` (`monitor:delete`). Refused while it runs. Its runs stay in the project's
 * history (unlinked from the monitor; the run snapshot keeps the monitor's name).
 */
export async function deleteMonitor(scope: MonitorScope, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dvt-monitor-run:${scope.monitorId}`}))`;
    const running = await tx.run.findFirst({ where: { monitorId: scope.monitorId, status: 'RUNNING' }, select: { id: true } });
    if (running) throw new ServiceError(409, 'RUN_IN_PROGRESS', 'The monitor is running; wait for the run to finish', { runningRunId: running.id });
    // Flow instances never disappear without a recorded reason (CLAUDE.md flow health rules).
    const tracked = await tx.flowInstance.count({ where: { monitorId: scope.monitorId } });
    if (tracked) throw new ServiceError(409, 'MONITOR_TRACKS_FLOWS', `The monitor tracks ${tracked} flow ${tracked === 1 ? 'instance' : 'instances'}; disable it instead of deleting it`);
    const runs = await tx.run.updateMany({ where: { monitorId: scope.monitorId }, data: { monitorId: null } });
    await tx.monitor.delete({ where: { id: scope.monitorId } });
    await audit(tx, { ...by, action: 'monitor.deleted', buId: scope.buId, target: { type: 'monitor', id: scope.monitorId, label: scope.monitorName }, details: { runsKept: runs.count } });
  });
  await syncSchedulesSafely(scope.monitorId);
}

/** `GET /api/monitors/:id/runs`: the monitor's run history, newest first. */
export async function listMonitorRuns(monitorId: string, page = 1, pageSize = 25) {
  const where = { monitorId, deletedAt: null };
  const [total, runs] = await Promise.all([
    prisma.run.count({ where }),
    prisma.run.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true, trigger: true, status: true, rawStatus: true, statusReason: true, startedAt: true, finishedAt: true, durationMs: true,
        windowStart: true, windowEnd: true, checksTotal: true, checksPassed: true, checksFailed: true, checksErrored: true, defectsTotal: true,
        freshnessAttempts: true, upstreamRunId: true, querySetVersion: true, ruleSetVersion: true,
      },
    }),
  ]);
  return { total, page, pageSize, runs };
}

/** `GET /api/monitors/:id/next-runs`: the next 5 run times with the window each would bind (MR §13). */
export async function monitorNextRuns(monitorId: string, from = new Date()) {
  const m = await prisma.monitor.findUniqueOrThrow({
    where: { id: monitorId },
    select: { enabled: true, scheduleType: true, scheduleConfig: true, cronExpressions: true, timezone: true, windowMode: true, windowConfig: true },
  });
  const schedule = describeSchedule((m.scheduleConfig as ScheduleConfig | null) ?? { type: 'MANUAL' }, m.timezone);
  if (!m.enabled || m.scheduleType === 'MANUAL') return { schedule, enabled: m.enabled, runs: [] };
  const settings = { windowMode: m.windowMode as WindowMode, windowConfig: (m.windowConfig as WindowConfig | null) ?? null, scheduleType: m.scheduleType as ScheduleType, cronExpressions: m.cronExpressions, timezone: m.timezone };
  return {
    schedule,
    enabled: true,
    runs: nextRunTimes(m.cronExpressions, m.timezone, 5, from).map((at) => {
      let window: { start: Date; end: Date } | null = null;
      try {
        window = monitorWindow(settings, at);
      } catch {
        window = null;
      }
      return { at, window };
    }),
  };
}

// ── Read helpers for the monitor UI (MR §12.2–12.4) ─────────────────────────

/** Current tier totals per run (sum of its check results' current counts; Match is never counted). */
export async function runTierTotals(runIds: string[]): Promise<Map<string, { expected: number; review: number; extreme: number }>> {
  const out = new Map<string, { expected: number; review: number; extreme: number }>();
  if (!runIds.length) return out;
  const rows = await prisma.checkResult.findMany({ where: { runId: { in: runIds } }, select: { runId: true, tierCounts: true } });
  for (const r of rows) {
    const c = readStoredTierCounts(r.tierCounts);
    const t = out.get(r.runId) ?? { expected: 0, review: 0, extreme: 0 };
    if (c) {
      t.expected += c.expected;
      t.review += c.review;
      t.extreme += c.extreme;
    }
    out.set(r.runId, t);
  }
  return out;
}

const BOARD_CONNECTION = { select: { id: true, name: true, label: true, engine: true } } as const;

/** A monitor with everything the board, the detail page and the edit form show. Freshness SQL included: callers decide who sees it. */
const MONITOR_FULL = {
  ...MONITOR_SUMMARY,
  projectId: true,
  freshnessConfig: true,
  sourceConnection: BOARD_CONNECTION,
  targetConnection: BOARD_CONNECTION,
  upstream: { select: { condition: true, upstream: { select: { id: true, name: true } } }, orderBy: { upstream: { name: 'asc' as const } } },
  downstream: { select: { condition: true, downstream: { select: { id: true, name: true } } }, orderBy: { downstream: { name: 'asc' as const } } },
  runs: {
    where: { deletedAt: null },
    orderBy: { startedAt: 'desc' as const },
    take: 1,
    select: { id: true, status: true, statusReason: true, startedAt: true, finishedAt: true, windowStart: true, windowEnd: true },
  },
} satisfies Prisma.MonitorSelect;

export type MonitorView = Prisma.MonitorGetPayload<{ select: typeof MONITOR_FULL }> & {
  lastRun: { id: string; status: string; statusReason: string | null; startedAt: Date; finishedAt: Date | null; windowStart: Date | null; windowEnd: Date | null } | null;
  lastTiers: { expected: number; review: number; extreme: number } | null;
  nextRun: Date | null;
};

function nextRunOf(m: { enabled: boolean; scheduleType: string; cronExpressions: string[]; timezone: string }, now: Date): Date | null {
  if (!m.enabled || m.scheduleType === 'MANUAL' || !m.cronExpressions.length) return null;
  try {
    return nextRunTimes(m.cronExpressions, m.timezone, 1, now)[0] ?? null;
  } catch {
    return null;
  }
}

async function withRunFacts<T extends Prisma.MonitorGetPayload<{ select: typeof MONITOR_FULL }>>(rows: T[], now: Date): Promise<(T & Omit<MonitorView, keyof T>)[]> {
  const tiers = await runTierTotals(rows.flatMap((m) => m.runs.map((r) => r.id)));
  return rows.map((m) => {
    const lastRun = m.runs[0] ?? null;
    return { ...m, lastRun, lastTiers: lastRun ? (tiers.get(lastRun.id) ?? null) : null, nextRun: nextRunOf(m, now) };
  });
}

/** Monitors board (§12.2): every monitor of the project with its last run, tier totals and next run. */
export async function monitorBoard(projectId: string, now = new Date()): Promise<MonitorView[]> {
  const rows = await prisma.monitor.findMany({ where: { projectId }, orderBy: { name: 'asc' }, select: MONITOR_FULL });
  return withRunFacts(rows, now);
}

/** One monitor for the detail and edit pages (§12.4); null when it does not exist. */
export async function monitorView(monitorId: string, now = new Date()): Promise<MonitorView | null> {
  const m = await prisma.monitor.findUnique({ where: { id: monitorId }, select: MONITOR_FULL });
  return m ? ((await withRunFacts([m], now))[0] ?? null) : null;
}

/** Run history with tier totals per run (§12.4 Runs tab). */
export async function monitorRunsWithTiers(monitorId: string, page = 1, pageSize = 25) {
  const r = await listMonitorRuns(monitorId, Math.max(1, page), pageSize);
  const tiers = await runTierTotals(r.runs.map((x) => x.id));
  return { ...r, runs: r.runs.map((x) => ({ ...x, tiers: tiers.get(x.id) ?? null })) };
}

/** The checks of the monitor's query set, with whether the monitor runs each (§12.4 Checks tab). No SQL. */
export async function monitorChecks(monitorId: string) {
  const m = await prisma.monitor.findUniqueOrThrow({
    where: { id: monitorId },
    select: { checkSelection: true, querySet: { select: { checks: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { name: true, description: true, keyColumns: true, sourceSql: true, targetSql: true } } } } },
  });
  const selected = Array.isArray(m.checkSelection) ? new Set(m.checkSelection as string[]) : null;
  return m.querySet.checks.map((c) => ({
    name: c.name,
    description: c.description,
    keyColumns: c.keyColumns,
    usesWindow: usesWindow(c.sourceSql) || usesWindow(c.targetSql),
    selected: selected ? selected.has(c.name) : true,
  }));
}

/** Other monitors of the project (upstream candidates for the wizard). */
export function monitorPeers(projectId: string, excludeId: string | null) {
  return prisma.monitor.findMany({ where: { projectId, ...(excludeId ? { id: { not: excludeId } } : {}) }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
}

/** Project facts the monitor pages need (name and default time zone). Callers pass an authorized project id. */
export function monitorProjectFacts(projectId: string) {
  return prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true, timezone: true, bu: { select: { name: true } } } });
}
