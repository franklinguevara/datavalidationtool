import 'server-only';
import { prisma } from '@/lib/db';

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
