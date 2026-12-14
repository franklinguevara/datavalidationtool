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
import { monitorWindow, type ScheduleType, type WindowConfig, type WindowMode } from '@/lib/windows';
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
    select: { ...CONNECTION_SUMMARY, _count: { select: { sourceOfMonitors: true, targetOfMonitors: true } } },
  });
  return rows.map(({ _count, ...c }) => ({ ...c, usedByMonitors: _count.sourceOfMonitors + _count.targetOfMonitors }));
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
        select: { id: true, status: true, tierStatus: true, startedAt: true, finishedAt: true, windowStart: true, windowEnd: true },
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
  const [connections, querySet, ruleSet, monitors, edges] = await Promise.all([
    tx.connection.findMany({ where: { projectId }, select: { id: true, engine: true } }),
    tx.querySet.findFirst({
      where: { id: m.querySetId, projectId },
      select: { id: true, firstUsedEngines: true, checks: { select: { name: true, sourceSql: true, targetSql: true } } },
    }),
    m.ruleSetId ? tx.ruleSet.findFirst({ where: { id: m.ruleSetId, projectId }, select: { id: true, yaml: true } }) : null,
    tx.monitor.findMany({ where: { projectId, ...(monitorId ? { id: { not: monitorId } } : {}) }, select: { id: true, name: true } }),
    tx.monitorLink.findMany({ where: { downstream: { projectId } }, select: { upstreamId: true, downstreamId: true } }),
  ]);
  return {
    monitorId,
    connections,
    querySet: querySet ? { id: querySet.id, checks: querySet.checks, firstUsedEngines: (querySet.firstUsedEngines as { source?: string; target?: string } | null) ?? null } : null,
    ruleSet: ruleSet ? { id: ruleSet.id, parses: parseRuleSet(ruleSet.yaml).ok } : null,
    monitors,
    edges,
    maxDepth: env().DVT_MAX_CHAIN_DEPTH,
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
      await tx.monitor.update({ where: { id: scope.monitorId }, data: { ...data, syncFromProject: false } });
      await tx.monitorLink.deleteMany({ where: { downstreamId: scope.monitorId } });
      if (m.upstream.length) await tx.monitorLink.createMany({ data: m.upstream.map((u) => ({ upstreamId: u.monitorId, downstreamId: scope.monitorId, condition: u.condition })) });
      await rememberEngines(tx, m.querySetId, m.sourceConnectionId, m.targetConnectionId);
      const changed = (Object.keys(data) as (keyof typeof data)[]).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(data[k] ?? null));
      const target = { type: 'monitor', id: scope.monitorId, label: m.name };
      if (before.enabled !== m.enabled) await audit(tx, { ...by, action: m.enabled ? 'monitor.enabled' : 'monitor.disabled', buId: scope.buId, target });
      const rest = changed.filter((k) => k !== 'enabled');
      if (rest.length || before.syncFromProject) await audit(tx, { ...by, action: 'monitor.updated', buId: scope.buId, target, details: { changed: rest, upstream: m.upstream.length } });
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
        id: true, trigger: true, status: true, tierStatus: true, statusReason: true, startedAt: true, finishedAt: true, durationMs: true,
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
