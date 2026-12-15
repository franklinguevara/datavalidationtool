import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { funnelOf, trendByDay, type StatRow } from '@/lib/flows/board';
import { parseFlow } from '@/lib/flows/parse';
import type { FlowDefinition } from '@/lib/flows/types';
import { zonedMidnight } from '@/lib/windows';
import { BOARD_PAGE_SIZE, OPEN_TRIAGE_STATUSES, type BoardQuery } from '@/lib/validation/flow';

/**
 * Flow board and order page data (SPEC_FLOW_HEALTH §7, §9). Callers have checked `flow:read` on the project
 * (or the instance). Nothing here returns SQL, connection details or secrets: flow keys, system IDs, key map
 * attributes, stage times and totals, and the problems the engine recorded.
 */

export interface StoredProblem {
  stageId: string | null;
  system: 'source' | 'target' | null;
  rule: string | null;
  facet: string;
  tier: 'REVIEW' | 'EXTREME';
  kind: 'progression' | 'value';
  detail: string;
  /** Accepted in triage (FH §6.1): shown, but counted as Expected. */
  accepted?: boolean;
}

const OPEN_TRIAGE = OPEN_TRIAGE_STATUSES;
/** Instance statuses at which an open triage item can be resolved (FH §6.1). */
export const RESOLVABLE = ['HEALTHY', 'COMPLETED', 'CANCELLED'] as const;

/** The flows of a project, current definition parsed (board picker, stage labels). */
async function projectFlows(projectId: string) {
  const rows = await prisma.flowDefinition.findMany({ where: { projectId }, orderBy: { name: 'asc' }, select: { id: true, name: true, parsed: true } });
  return rows.map((r) => ({ id: r.id, name: r.name, definition: r.parsed as unknown as FlowDefinition }));
}

/** Day `YYYY-MM-DD` in `tz` → the instant it starts. */
function dayStart(day: string, tz: string, plusDays = 0): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const n = new Date(Date.UTC(y, m - 1, d + plusDays));
  return zonedMidnight(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate(), tz);
}

/** The work list filter (also the selection of a bulk triage change). */
export function boardWhere(projectId: string, flowName: string, q: BoardQuery, tz: string, now: Date): Prisma.FlowInstanceWhereInput {
  const and: Prisma.FlowInstanceWhereInput[] = [{ projectId, flowName }];
  if (q.view === 'open') and.push({ closedAt: null });
  if (q.view === 'closed') and.push({ closedAt: { not: null } });
  if (q.status) and.push({ status: q.status });
  if (q.tier) and.push({ tier: q.tier });
  if (q.stage && (q.state || q.system)) {
    and.push({ stages: { some: { stageId: q.stage, ...(q.system ? { system: q.system } : {}), ...(q.state ? { state: q.state } : {}) } } });
  } else if (q.stage) {
    and.push({ problems: { array_contains: [{ stageId: q.stage }] } });
  }
  if (q.rule) and.push({ problems: { array_contains: [{ rule: q.rule }] } });
  if (q.q) {
    const contains = { contains: q.q, mode: 'insensitive' as const };
    and.push({ OR: [{ flowKey: contains }, { sourceId: contains }, { targetId: contains }] });
  }
  if (q.from) and.push({ startedAt: { gte: dayStart(q.from, tz) } });
  if (q.to) and.push({ startedAt: { lt: dayStart(q.to, tz, 1) } });
  for (const [name, value] of Object.entries(q.attrs)) and.push({ attributes: { path: [name], equals: value } });
  const openTriage = { status: { in: [...OPEN_TRIAGE] } };
  if (q.triage === 'open') and.push({ triage: openTriage });
  if (q.triage === 'overdue') and.push({ triage: { ...openTriage, dueAt: { lt: now } } });
  if (q.triage === 'unassigned') and.push({ triage: { ...openTriage, ownerUserId: null } });
  if (q.triage === 'closed') and.push({ triage: { status: { in: ['RESOLVED', 'ACCEPTED'] } } });
  if (q.triage === 'any') and.push({ triage: { isNot: null } });
  if (q.owner) and.push({ triage: { ownerUserId: q.owner } });
  if (q.cause) and.push({ triage: { causeCategory: q.cause } });
  return { AND: and };
}

export async function getFlowBoard(projectId: string, q: BoardQuery, now: Date, tz: string) {
  const flows = await projectFlows(projectId);
  const current = flows.find((f) => f.name === q.flow) ?? flows[0];
  const flowChoices = flows.map((f) => ({ name: f.name, label: f.definition.label ?? f.name }));
  if (!current) return { flows: flowChoices, flow: null };
  const def = current.definition;
  const base = { projectId, flowName: current.name };

  const monitors = await prisma.monitor.findMany({ where: { projectId, flowDefinitionId: current.id }, select: { id: true, name: true } });
  const where = boardWhere(projectId, current.name, q, tz, now);
  const [openByStatus, completed24h, overdueTriage, total, rows, latestRuns, trendRuns] = await Promise.all([
    prisma.flowInstance.groupBy({ by: ['status'], where: { ...base, closedAt: null }, _count: { _all: true } }),
    prisma.flowInstance.count({ where: { ...base, status: 'COMPLETED', closedAt: { gte: new Date(now.getTime() - 86_400_000) } } }),
    prisma.flowTriage.count({ where: { instance: base, status: { in: [...OPEN_TRIAGE] }, dueAt: { lt: now } } }),
    prisma.flowInstance.count({ where }),
    prisma.flowInstance.findMany({
      where,
      // Open first (Broken → Diverged → Delayed → Healthy by the enum order), worst tier, oldest; then the latest closed.
      orderBy: [{ closedAt: { sort: 'desc', nulls: 'first' } }, { status: 'desc' }, { tier: 'desc' }, { startedAt: 'asc' }, { id: 'asc' }],
      skip: (q.page - 1) * BOARD_PAGE_SIZE,
      take: BOARD_PAGE_SIZE,
      select: {
        id: true,
        flowKey: true,
        sourceId: true,
        targetId: true,
        attributes: true,
        startedAt: true,
        closedAt: true,
        status: true,
        tier: true,
        problems: true,
        triage: { select: { ownerUserId: true, status: true, dueAt: true, causeCategory: true } },
      },
    }),
    Promise.all(
      monitors.map((m) =>
        prisma.run.findFirst({
          where: { monitorId: m.id, deletedAt: null, flowRunStats: { some: { flowName: current.name } } },
          orderBy: [{ windowEnd: 'desc' }, { startedAt: 'desc' }],
          select: { id: true, windowEnd: true, flowRunStats: { where: { flowName: current.name } } },
        }),
      ),
    ),
    prisma.run.findMany({
      where: { monitorId: { in: monitors.map((m) => m.id) }, deletedAt: null, flowSummary: { not: Prisma.DbNull }, windowEnd: { gte: new Date(now.getTime() - 31 * 86_400_000) } },
      select: { monitorId: true, windowEnd: true, flowSummary: true },
    }),
  ]);

  const owners = [...new Set(rows.map((r) => r.triage?.ownerUserId).filter((x): x is string => Boolean(x)))];
  const ownerName = new Map((await prisma.user.findMany({ where: { id: { in: owners } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const count = (s: string) => openByStatus.find((g) => g.status === s)?._count._all ?? 0;
  const stats: StatRow[] = latestRuns.flatMap((r) => r?.flowRunStats ?? []);
  const stageLabel = new Map(def.stages.map((s) => [s.id, s.label]));

  return {
    flows: flowChoices,
    flow: {
      name: current.name,
      label: def.label,
      systems: def.systems,
      attributes: def.keyMap.attributes,
      stages: def.stages.filter((s) => s.enabled).map((s) => ({ id: s.id, label: s.label, side: s.side })),
      rules: (def.healthRules ?? []).map((r) => r.name),
      monitors,
    },
    kpis: {
      open: openByStatus.reduce((n, g) => n + g._count._all, 0),
      healthy: count('HEALTHY'),
      delayed: count('DELAYED'),
      diverged: count('DIVERGED'),
      broken: count('BROKEN'),
      completed24h,
      overdueTriage,
    },
    funnel: { stages: funnelOf(def, stats), asOf: latestRuns.map((r) => r?.windowEnd).filter((d): d is Date => Boolean(d)).sort((a, b) => b.getTime() - a.getTime())[0]?.toISOString() ?? null },
    trend: trendByDay(
      trendRuns
        .filter((r) => r.monitorId && r.windowEnd && (r.flowSummary as { flow?: string } | null)?.flow === current.name)
        .map((r) => ({ monitorId: r.monitorId!, evaluatedAt: r.windowEnd!, byStatus: (r.flowSummary as { byStatus?: Record<string, number> }).byStatus ?? {} })),
      now,
      tz,
    ),
    list: {
      total,
      page: q.page,
      pageSize: BOARD_PAGE_SIZE,
      rows: rows.map((r) => {
        const first = ((r.problems as StoredProblem[] | null) ?? []).find((p) => !p.accepted) ?? null;
        return {
          id: r.id,
          flowKey: r.flowKey,
          sourceId: r.sourceId,
          targetId: r.targetId,
          attributes: (r.attributes as Record<string, string | number | boolean | null> | null) ?? {},
          startedAt: r.startedAt.toISOString(),
          closedAt: r.closedAt?.toISOString() ?? null,
          status: r.status,
          tier: r.tier,
          firstProblem: first ? { ...first, stageLabel: first.stageId ? (stageLabel.get(first.stageId) ?? first.stageId) : null } : null,
          owner: r.triage?.ownerUserId ? { id: r.triage.ownerUserId, name: ownerName.get(r.triage.ownerUserId) ?? 'Deleted user' } : null,
          triageStatus: r.triage?.status ?? null,
          cause: r.triage?.causeCategory ?? null,
          dueAt: r.triage?.dueAt?.toISOString() ?? null,
          overdue: Boolean(r.triage?.dueAt && r.triage.dueAt < now && (OPEN_TRIAGE as readonly string[]).includes(r.triage.status)),
        };
      }),
    },
  };
}
export type FlowBoard = Awaited<ReturnType<typeof getFlowBoard>>;

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Value differences (MR run report rows) of one order, per compare stage, from the latest run of its monitor
 * that compared it: once an order leaves the look-back window its last run no longer compares it.
 */
export async function orderDifferences(db: Db, i: { monitorId: string; flowKey: string }, def: FlowDefinition | null) {
  const compareChecks = new Map((def?.stages ?? []).filter((s) => s.compare && s.check).map((s) => [s.check!, s.id]));
  const keyed = { key: { path: ['flow_key'], equals: i.flowKey } } as const;
  const run = compareChecks.size
    ? await db.checkResult.findFirst({
        where: { checkName: { in: [...compareChecks.keys()] }, rawStatus: { not: 'ERROR' }, run: { monitorId: i.monitorId, deletedAt: null }, defects: { some: keyed } },
        orderBy: [{ run: { windowEnd: 'desc' } }, { run: { startedAt: 'desc' } }],
        select: { runId: true, run: { select: { windowEnd: true } } },
      })
    : null;
  const differences = run
    ? await db.defect.findMany({
        where: { checkResult: { runId: run.runId, checkName: { in: [...compareChecks.keys()] } }, ...keyed },
        orderBy: [{ checkResult: { checkName: 'asc' } }, { column: 'asc' }],
        take: 200,
        select: { id: true, type: true, key: true, column: true, sourceValue: true, targetValue: true, tier: true, ruleName: true, status: true, checkResult: { select: { id: true, checkName: true } } },
      })
    : [];
  return { compareChecks, run, differences };
}

/** The flow definition an instance was last evaluated with; the current one if that version is gone. */
export async function instanceDefinition(db: Db, i: { projectId: string; flowName: string; flowVersion: number }) {
  const version = await db.flowDefinitionVersion.findFirst({ where: { flowDefinition: { projectId: i.projectId, name: i.flowName }, version: i.flowVersion }, select: { yaml: true } });
  const current = await db.flowDefinition.findFirst({ where: { projectId: i.projectId, name: i.flowName }, select: { id: true, parsed: true } });
  const fromVersion = version ? parseFlow(version.yaml) : null;
  return { def: fromVersion?.ok ? fromVersion.flow : ((current?.parsed as unknown as FlowDefinition | undefined) ?? null), currentId: current?.id ?? null };
}

/**
 * Order page (FH §7): the instance, its stage events in the flow's order, transitions newest first, triage,
 * and the value differences of its `compare: true` stages in the run that last evaluated it.
 */
export async function getFlowInstance(instanceId: string) {
  const i = await prisma.flowInstance.findUniqueOrThrow({
    where: { id: instanceId },
    include: {
      stages: true,
      transitions: { orderBy: [{ at: 'desc' }, { id: 'desc' }], take: 200 },
      triage: true,
      monitor: { select: { id: true, name: true, flowDefinitionId: true } },
    },
  });
  // The definition the instance was last evaluated with (labels, order, limits).
  const { def, currentId } = await instanceDefinition(prisma, i);

  const users = [i.triage?.ownerUserId, i.triage?.resolvedByUserId].filter((x): x is string => Boolean(x));
  const names = new Map((await prisma.user.findMany({ where: { id: { in: users } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const runIds = [...new Set([i.lastEvaluatedRunId, ...i.transitions.map((t) => t.runId)].filter((x): x is string => Boolean(x)))];
  const runs = new Map((await prisma.run.findMany({ where: { id: { in: runIds }, deletedAt: null }, select: { id: true, windowEnd: true } })).map((r) => [r.id, r]));

  const { compareChecks, run: latestCompared, differences } = await orderDifferences(prisma, { monitorId: i.monitorId, flowKey: i.flowKey }, def);

  const order = new Map((def?.stages ?? []).map((s, n) => [s.id, n]));
  return {
    id: i.id,
    projectId: i.projectId,
    flow: def
      ? {
          name: i.flowName,
          version: i.flowVersion,
          label: def.label,
          entity: def.entity,
          systems: def.systems,
          trackForMinutes: def.trackForMinutes,
          stages: def.stages.map((s) => ({ id: s.id, label: s.label, side: s.side, after: s.after, withinMinutes: s.withinMinutes, enabled: s.enabled, compare: s.compare, cardinality: s.cardinality, repeatable: s.repeatable })),
          definitionId: currentId,
        }
      : { name: i.flowName, version: i.flowVersion, label: i.flowName, entity: 'order', systems: { source: 'Source', target: 'Target' }, trackForMinutes: null, stages: [], definitionId: currentId },
    monitor: { id: i.monitor.id, name: i.monitor.name },
    flowKey: i.flowKey,
    sourceId: i.sourceId,
    targetId: i.targetId,
    attributes: (i.attributes as Record<string, string | number | boolean | null> | null) ?? {},
    startedAt: i.startedAt.toISOString(),
    status: i.status,
    tier: i.tier,
    endingSource: i.endingSource,
    endingTarget: i.endingTarget,
    closedAt: i.closedAt?.toISOString() ?? null,
    reopenedAt: i.reopenedAt?.toISOString() ?? null,
    evaluatedAt: i.lastEvaluatedRunId ? (runs.get(i.lastEvaluatedRunId)?.windowEnd?.toISOString() ?? null) : null,
    lastRunId: i.lastEvaluatedRunId && runs.has(i.lastEvaluatedRunId) ? i.lastEvaluatedRunId : null,
    problems: (i.problems as StoredProblem[] | null) ?? [],
    stages: [...i.stages]
      .sort((a, b) => (order.get(a.stageId) ?? 999) - (order.get(b.stageId) ?? 999) || a.system.localeCompare(b.system))
      .map((s) => ({
        stageId: s.stageId,
        system: s.system as 'source' | 'target',
        state: s.state,
        firstAt: s.firstAt?.toISOString() ?? null,
        latestAt: s.latestAt?.toISOString() ?? null,
        occurrences: s.occurrences,
        totals: (s.totals as Record<string, string> | null) ?? null,
        worstValueTier: s.worstValueTier,
        dueAt: s.dueAt?.toISOString() ?? null,
        overdue: s.overdue,
        outOfOrder: s.outOfOrder,
        problems: (s.problems as { rule: string | null; tier: string; detail: string; facet: string; system: string | null }[] | null) ?? [],
      })),
    transitions: i.transitions.map((t) => ({
      id: t.id,
      at: t.at.toISOString(),
      runId: t.runId && runs.has(t.runId) ? t.runId : null,
      evaluatedAt: t.runId ? (runs.get(t.runId)?.windowEnd?.toISOString() ?? null) : null,
      fromStatus: t.fromStatus,
      toStatus: t.toStatus,
      fromTier: t.fromTier,
      toTier: t.toTier,
      reason: t.reason,
    })),
    triage: i.triage
      ? {
          status: i.triage.status,
          owner: i.triage.ownerUserId ? { id: i.triage.ownerUserId, name: names.get(i.triage.ownerUserId) ?? 'Deleted user' } : null,
          causeCategory: i.triage.causeCategory,
          notes: i.triage.notes,
          dueAt: i.triage.dueAt?.toISOString() ?? null,
          openedAt: i.triage.openedAt.toISOString(),
          overdue: Boolean(i.triage.dueAt && i.triage.dueAt < new Date() && (OPEN_TRIAGE as readonly string[]).includes(i.triage.status)),
          resolvedAt: i.triage.resolvedAt?.toISOString() ?? null,
          resolvedBy: i.triage.resolvedByUserId ? (names.get(i.triage.resolvedByUserId) ?? 'Deleted user') : null,
          acceptedReason: i.triage.acceptedReason,
          /** Resolved needs the order Healthy, Completed or Cancelled now (a run after the problem). */
          resolvable: (RESOLVABLE as readonly string[]).includes(i.status),
        }
      : null,
    differencesRun: latestCompared ? { id: latestCompared.runId, evaluatedAt: latestCompared.run.windowEnd?.toISOString() ?? null } : null,
    differences: differences.map((d) => ({
      id: d.id,
      stageId: compareChecks.get(d.checkResult.checkName) ?? null,
      checkName: d.checkResult.checkName,
      checkResultId: d.checkResult.id,
      type: d.type,
      key: d.key as Record<string, string | null> | null,
      column: d.column,
      sourceValue: d.sourceValue,
      targetValue: d.targetValue,
      tier: d.status === 'ACCEPTED' ? 'EXPECTED' : d.tier,
      ruleName: d.ruleName,
    })),
  };
}
export type FlowInstanceView = Awaited<ReturnType<typeof getFlowInstance>>;
