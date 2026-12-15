import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { worstFirst, type FlowOutput, type InstanceResult, type PriorInstance, type StageState, type System } from '@/lib/flows/engine';
import type { AttributeValue, FlowDefinition } from '@/lib/flows/types';
import { audit, SYSTEM_AUDIT } from '@/lib/repos/audit';

/**
 * Flow instance persistence (SPEC_FLOW_HEALTH §4.1 steps 1, 5, 8–10, §5). Each chunk of instances is one
 * transaction: the instance, its stage events, its transition and the audit record of a status change are
 * written together (CLAUDE.md flow health rules). Instances the engine did not return (closed, not reopened)
 * are left untouched.
 */

/** Instances per transaction. */
const CHUNK = 200;
/** Unmapped rows kept on the run (all are counted). */
export const UNMAPPED_KEPT = 500;

export type StoredPrior = PriorInstance & { id: string };

/** Open instances of the monitor's flow, plus closed ones a correction could still reopen. */
export async function loadPriorInstances(monitorId: string, flow: FlowDefinition, now: Date): Promise<StoredPrior[]> {
  const reopenable = flow.corrections ? new Date(now.getTime() - flow.corrections.reopensForMinutes * 60_000) : null;
  const rows = await prisma.flowInstance.findMany({
    where: { monitorId, flowName: flow.flow, OR: [{ closedAt: null }, ...(reopenable ? [{ closedAt: { gte: reopenable } }] : [])] },
    include: { stages: true },
    orderBy: { flowKey: 'asc' },
  });
  return rows.map((r) => ({
    id: r.id,
    flowKey: r.flowKey,
    sourceId: r.sourceId,
    targetId: r.targetId,
    attributes: (r.attributes as Record<string, AttributeValue> | null) ?? null,
    startedAt: r.startedAt,
    status: r.status,
    tier: r.tier,
    endingSource: r.endingSource,
    endingTarget: r.endingTarget,
    closedAt: r.closedAt,
    reopenedAt: r.reopenedAt,
    stages: r.stages.map((s) => ({
      stageId: s.stageId,
      system: s.system as System,
      state: s.state as StageState,
      firstAt: s.firstAt,
      latestAt: s.latestAt,
      occurrences: s.occurrences,
      totals: (s.totals as Record<string, string> | null) ?? null,
    })),
  }));
}

export interface PersistSummary {
  instances: number;
  created: number;
  transitions: number;
  closed: number;
  reopened: number;
  unmapped: number;
  byStatus: Record<string, number>;
}

interface PersistInput {
  runId: string;
  projectId: string;
  monitorId: string;
  buId: string;
  label: string;
  flow: FlowDefinition;
  flowVersion: number;
  now: Date;
  output: FlowOutput;
  prior: readonly StoredPrior[];
  skipped?: { reason: string; count: number }[];
}

const json = (v: unknown) => (v ?? undefined) as Prisma.InputJsonValue | undefined;

function instanceData(i: InstanceResult, p: PersistInput) {
  return {
    flowVersion: p.flowVersion,
    sourceId: i.sourceId,
    targetId: i.targetId,
    attributes: json(i.attributes),
    startedAt: i.startedAt,
    status: i.status,
    tier: i.tier,
    endingSource: i.endingSource,
    endingTarget: i.endingTarget,
    closedAt: i.closedAt,
    reopenedAt: i.reopenedAt,
    lastEvaluatedRunId: p.runId,
    // Worst first, as the engine orders them: the work list shows the first one.
    problems: i.problems.length ? (worstFirst(i.problems).map((pr) => ({ stageId: pr.stageId, system: pr.system, rule: pr.rule, facet: pr.facet, tier: pr.tier, kind: pr.kind, detail: pr.detail })) as Prisma.InputJsonValue) : Prisma.DbNull,
  };
}

export async function persistFlowEvaluation(p: PersistInput): Promise<PersistSummary> {
  const priorId = new Map(p.prior.map((x) => [x.flowKey, x.id]));
  const summary: PersistSummary = { instances: p.output.instances.length, created: 0, transitions: 0, closed: 0, reopened: 0, unmapped: p.output.unmapped.length, byStatus: {} };
  for (let i = 0; i < p.output.instances.length; i += CHUNK) {
    const chunk = p.output.instances.slice(i, i + CHUNK);
    await prisma.$transaction(
      async (tx) => {
        const ids = new Map<string, string>();
        const fresh = chunk.filter((x) => !priorId.has(x.flowKey));
        if (fresh.length) {
          const created = await tx.flowInstance.createManyAndReturn({
            data: fresh.map((x) => ({ projectId: p.projectId, monitorId: p.monitorId, flowName: p.flow.flow, flowKey: x.flowKey, ...instanceData(x, p) })),
            select: { id: true, flowKey: true },
          });
          for (const c of created) ids.set(c.flowKey, c.id);
        }
        for (const x of chunk.filter((y) => priorId.has(y.flowKey))) {
          const id = priorId.get(x.flowKey)!;
          ids.set(x.flowKey, id);
          await tx.flowInstance.update({ where: { id }, data: instanceData(x, p) });
        }
        const instanceIds = [...ids.values()];
        await tx.flowStageEvent.deleteMany({ where: { instanceId: { in: instanceIds } } });
        await tx.flowStageEvent.createMany({
          data: chunk.flatMap((x) =>
            x.events.map((e) => ({
              instanceId: ids.get(x.flowKey)!,
              stageId: e.stageId,
              system: e.system,
              state: e.state,
              firstAt: e.firstAt,
              latestAt: e.latestAt,
              occurrences: e.occurrences,
              totals: json(e.totals),
              worstValueTier: e.worstValueTier,
              dueAt: e.dueAt,
              overdue: e.overdue,
              outOfOrder: e.outOfOrder,
              problems: e.problems.length ? (e.problems.map((pr) => ({ rule: pr.rule, tier: pr.tier, detail: pr.detail, facet: pr.facet, system: pr.system })) as Prisma.InputJsonValue) : undefined,
              updatedRunId: p.runId,
            })),
          ),
        });
        const moved = chunk.filter((x) => x.transition);
        if (moved.length) {
          await tx.flowTransition.createMany({
            data: moved.map((x) => ({ instanceId: ids.get(x.flowKey)!, runId: p.runId, ...x.transition!, at: p.now })),
          });
        }
        // FH §8 flowInstance.statusChanged (system actor): a change of status, a close or a reopen of a known instance.
        for (const x of moved) {
          const t = x.transition!;
          if (t.fromStatus === null) continue;
          await audit(tx, {
            ...SYSTEM_AUDIT,
            action: 'flowInstance.statusChanged',
            buId: p.buId,
            target: { type: 'flowInstance', id: ids.get(x.flowKey)!, label: `${p.label} · ${p.flow.flow} ${x.flowKey}` },
            details: { runId: p.runId, flow: p.flow.flow, fromStatus: t.fromStatus, toStatus: t.toStatus, fromTier: t.fromTier, toTier: t.toTier, closed: Boolean(x.closedAt), reopened: x.reopenedAt?.getTime() === p.now.getTime() },
          });
        }
      },
      { timeout: 120_000 },
    );
    for (const x of chunk) {
      if (!priorId.has(x.flowKey)) summary.created++;
      if (x.transition) summary.transitions++;
      if (x.closedAt?.getTime() === p.now.getTime()) summary.closed++;
      if (x.reopenedAt?.getTime() === p.now.getTime()) summary.reopened++;
      summary.byStatus[x.status] = (summary.byStatus[x.status] ?? 0) + 1;
    }
  }

  await prisma.$transaction([
    prisma.flowRunStat.deleteMany({ where: { runId: p.runId, flowName: p.flow.flow } }),
    prisma.flowRunStat.createMany({ data: p.output.stats.map((s) => ({ runId: p.runId, flowName: p.flow.flow, ...s })) }),
    prisma.run.update({
      where: { id: p.runId },
      data: {
        flowSummary: {
          flow: p.flow.flow,
          flowVersion: p.flowVersion,
          evaluatedAt: p.now.toISOString(),
          ...summary,
          unmappedRows: p.output.unmapped.slice(0, UNMAPPED_KEPT),
          skippedKeyMapRows: p.skipped ?? [],
        } as unknown as Prisma.InputJsonValue,
      },
    }),
  ]);
  return summary;
}
