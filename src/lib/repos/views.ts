import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { ServiceError } from '@/lib/projects/errors';
import { csvField } from '@/lib/runs/csv';
import { rangeBounds, viewDefinitionSchema, type ViewDefinition } from '@/lib/validation/views';
import { audit, type AuditCtx } from './audit';
import { can, type Actor } from '@/lib/authz/can';
import type { ResolvedScope, ViewScope } from './scope';

/** P2 §5.4 saved report views: definitions in the DB, data computed live on every open. */

const actorId = (by: AuditCtx) => ('label' in by.actor ? (by.actor.userId ?? null) : (by.actor.user?.id ?? null));
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';
const nameTaken = (name: string) => new ServiceError(409, 'NAME_TAKEN', `A view named "${name}" already exists in this business unit`);

/** Views listed for a viewer: the BU's shared views plus their own private ones. */
export async function listViews(buId: string, viewerId: string | null) {
  const views = await prisma.savedView.findMany({
    where: { buId, OR: [{ visibility: 'BU' }, ...(viewerId ? [{ createdById: viewerId }] : [])] },
    orderBy: { name: 'asc' },
  });
  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(views.map((v) => v.createdById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return views.map((v) => ({
    id: v.id,
    name: v.name,
    description: v.description,
    visibility: v.visibility,
    createdById: v.createdById,
    createdBy: names.get(v.createdById) ?? 'Deleted user',
    updatedAt: v.updatedAt.toISOString(),
  }));
}

export async function getView(viewId: string) {
  const v = await prisma.savedView.findUniqueOrThrow({ where: { id: viewId } });
  // Stored definitions are re-validated: a view saved by an older version still opens with defaults.
  const parsed = viewDefinitionSchema.safeParse(v.definition);
  return {
    id: v.id,
    buId: v.buId,
    name: v.name,
    description: v.description,
    visibility: v.visibility,
    createdById: v.createdById,
    definition: parsed.success ? parsed.data : null,
    updatedAt: v.updatedAt.toISOString(),
  };
}

/** Project IDs in a definition must all belong to the BU (never trust IDs from the client). */
async function assertProjects(tx: Prisma.TransactionClient, buId: string, def: ViewDefinition) {
  if (def.projectIds === 'ALL') return;
  const ids = [...new Set(def.projectIds)];
  const found = await tx.project.count({ where: { buId, id: { in: ids } } });
  if (found !== ids.length) throw new ServiceError(400, 'UNKNOWN_PROJECT', 'Some projects are not part of this business unit');
}

type ViewInput = { name: string; description?: string | null; visibility: 'PRIVATE' | 'BU'; definition: ViewDefinition };

export async function createView(scope: ResolvedScope, input: ViewInput, by: AuditCtx): Promise<{ id: string }> {
  const userId = actorId(by);
  if (!userId) throw new ServiceError(403, 'FORBIDDEN', 'Only people can create views');
  try {
    return await prisma.$transaction(async (tx) => {
      await assertProjects(tx, scope.buId, input.definition);
      const v = await tx.savedView.create({
        data: { buId: scope.buId, name: input.name, description: input.description ?? null, visibility: input.visibility, definition: input.definition as Prisma.InputJsonValue, createdById: userId },
      });
      await audit(tx, { ...by, action: 'view.created', buId: scope.buId, target: { type: 'view', id: v.id, label: v.name }, details: { visibility: v.visibility, definition: input.definition as Prisma.InputJsonValue } });
      return { id: v.id };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw nameTaken(input.name);
    throw e;
  }
}

export async function updateView(scope: ViewScope, patch: Partial<ViewInput>, by: AuditCtx): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      const before = await tx.savedView.findUniqueOrThrow({ where: { id: scope.viewId } });
      if (patch.definition) await assertProjects(tx, scope.buId, patch.definition);
      // Only the creator may make a shared view private (it would vanish for everyone else).
      if (patch.visibility === 'PRIVATE' && before.visibility === 'BU' && before.createdById !== actorId(by)) {
        throw new ServiceError(403, 'NOT_CREATOR', 'Only the creator can make this view private');
      }
      const after = await tx.savedView.update({
        where: { id: scope.viewId },
        data: {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.description !== undefined ? { description: patch.description ?? null } : {}),
          ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
          ...(patch.definition !== undefined ? { definition: patch.definition as Prisma.InputJsonValue } : {}),
        },
      });
      const changes: Record<string, Prisma.InputJsonValue | null> = {};
      for (const k of ['name', 'description', 'visibility'] as const) {
        if (before[k] !== after[k]) changes[k] = { before: before[k], after: after[k] } as Prisma.InputJsonValue;
      }
      if (patch.definition && JSON.stringify(before.definition) !== JSON.stringify(after.definition)) {
        changes.definition = { before: before.definition, after: after.definition } as Prisma.InputJsonValue;
      }
      if (Object.keys(changes).length) {
        await audit(tx, { ...by, action: 'view.updated', buId: scope.buId, target: { type: 'view', id: scope.viewId, label: after.name }, details: changes });
      }
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw nameTaken(patch.name ?? '');
    throw e;
  }
}

export async function deleteView(scope: ViewScope, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.savedView.delete({ where: { id: scope.viewId } });
    await audit(tx, { ...by, action: 'view.deleted', buId: scope.buId, target: { type: 'view', id: scope.viewId, label: scope.viewName } });
  });
}

// ── Live data ─────────────────────────────────────────────────────────────────

/** The view's projects that still exist in the BU, before the viewer's access is applied. */
export async function viewProjects(buId: string, def: ViewDefinition) {
  return prisma.project.findMany({
    where: { buId, ...(def.projectIds === 'ALL' ? {} : { id: { in: def.projectIds } }) },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
}

export const RUNS_LIST_LIMIT = 500;
const TOP_CHECKS = 10;
const day = (d: Date) => d.toISOString().slice(0, 10);

type Counts = Record<string, number>;
const add = (o: Counts, k: string, n = 1) => {
  o[k] = (o[k] ?? 0) + n;
};

/**
 * The five widgets (P2 §5.4) for the given projects (already filtered to what the viewer may read).
 * Days are UTC. Deleted runs never appear.
 */
export async function viewData(def: ViewDefinition, projects: readonly { id: string; name: string }[], opts: { now?: Date; runsLimit?: number } = {}) {
  const now = opts.now ?? new Date();
  const { from, to } = rangeBounds(def.timeRange, now);
  const f = def.filters;
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const runs = await prisma.run.findMany({
    where: {
      projectId: { in: projects.map((p) => p.id) },
      deletedAt: null,
      startedAt: { gte: from, lt: to },
      ...(f.triggers.length ? { trigger: { in: f.triggers } } : {}),
      ...(f.statuses.length ? { status: { in: f.statuses } } : {}),
    },
    orderBy: { startedAt: 'desc' },
    select: {
      id: true,
      projectId: true,
      trigger: true,
      status: true,
      rawStatus: true,
      startedAt: true,
      finishedAt: true,
      defectsTotal: true,
      signOff: { select: { revokedAt: true } },
      results: { select: { id: true, checkName: true, status: true, rawStatus: true, defectCount: true, defectsAccepted: true, defectSummary: true } },
    },
  });
  const checkOk = (name: string) => !f.checkNames.length || f.checkNames.includes(name);
  const typeOk = (t: string) => !f.defectTypes.length || f.defectTypes.includes(t as never);

  // Accepted defects per (check result, type), needed when accepted defects are excluded.
  const acceptedByType = new Map<string, Counts>();
  if (!f.includeAccepted) {
    const crIds = runs.flatMap((r) => r.results.filter((c) => c.defectsAccepted > 0).map((c) => c.id));
    if (crIds.length) {
      const g = await prisma.defect.groupBy({ by: ['checkResultId', 'type'], where: { checkResultId: { in: crIds }, status: 'ACCEPTED' }, _count: { _all: true } });
      for (const row of g) {
        const m = acceptedByType.get(row.checkResultId) ?? {};
        m[row.type] = row._count._all;
        acceptedByType.set(row.checkResultId, m);
      }
    }
  }

  const accepted = (r: (typeof runs)[number]) => r.results.reduce((n, c) => n + c.defectsAccepted, 0);
  const signedOff = (r: (typeof runs)[number]) => Boolean(r.signOff && !r.signOff.revokedAt);

  // 1. Latest status per project (projects without a matching run are listed too).
  const latest = projects.map((p) => {
    const r = runs.find((x) => x.projectId === p.id);
    return {
      projectId: p.id,
      project: p.name,
      runId: r?.id ?? null,
      startedAt: r?.startedAt.toISOString() ?? null,
      status: r?.status ?? null,
      defectsOpen: r ? r.defectsTotal - accepted(r) : null,
      defectsAccepted: r ? accepted(r) : null,
      signedOff: r ? signedOff(r) : null,
    };
  });

  // 2. Run status over time: per day, per project, per status.
  const statusOverTime: { day: string; projectId: string; project: string; counts: Counts }[] = [];
  const statusIdx = new Map<string, Counts>();
  for (const r of runs) {
    const key = `${day(r.startedAt)}|${r.projectId}`;
    let c = statusIdx.get(key);
    if (!c) {
      c = {};
      statusIdx.set(key, c);
      statusOverTime.push({ day: day(r.startedAt), projectId: r.projectId, project: projectName.get(r.projectId) ?? '', counts: c });
    }
    add(c, r.status);
  }
  statusOverTime.sort((a, b) => a.day.localeCompare(b.day) || a.project.localeCompare(b.project));

  // 3. Defects by type over time (all projects), honoring check/type filters and "include accepted".
  const defectsIdx = new Map<string, Counts>();
  for (const r of runs) {
    for (const c of r.results) {
      if (!checkOk(c.checkName) || !c.defectSummary) continue;
      const acc = acceptedByType.get(c.id) ?? {};
      for (const [type, n] of Object.entries(c.defectSummary as Counts)) {
        if (!typeOk(type)) continue;
        const v = n - (f.includeAccepted ? 0 : (acc[type] ?? 0));
        if (v <= 0) continue;
        const d = day(r.startedAt);
        const counts = defectsIdx.get(d) ?? {};
        add(counts, type, v);
        defectsIdx.set(d, counts);
      }
    }
  }
  const defectsOverTime = [...defectsIdx.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, counts]) => ({ day: d, counts }));

  // 4. Top failing checks: runs in which the check had open differences (Review or Extreme) or errored; with
  // accepted defects included, the raw status (before acceptances) counts.
  const failing = new Map<string, { projectId: string; project: string; checkName: string; failedRuns: number; erroredRuns: number; lastFailedAt: string }>();
  for (const r of runs) {
    for (const c of r.results) {
      if (!checkOk(c.checkName)) continue;
      const s = f.includeAccepted ? c.rawStatus : c.status;
      if (s !== 'REVIEW' && s !== 'EXTREME' && s !== 'ERROR') continue;
      const key = `${r.projectId}|${c.checkName}`;
      const e = failing.get(key) ?? { projectId: r.projectId, project: projectName.get(r.projectId) ?? '', checkName: c.checkName, failedRuns: 0, erroredRuns: 0, lastFailedAt: r.startedAt.toISOString() };
      if (s !== 'ERROR') e.failedRuns++;
      else e.erroredRuns++;
      failing.set(key, e);
    }
  }
  const topFailingChecks = [...failing.values()]
    .sort((a, b) => b.failedRuns + b.erroredRuns - (a.failedRuns + a.erroredRuns) || a.checkName.localeCompare(b.checkName))
    .slice(0, TOP_CHECKS);

  // 5. Runs list.
  const runsList = runs.slice(0, opts.runsLimit ?? RUNS_LIST_LIMIT).map((r) => ({
    id: r.id,
    projectId: r.projectId,
    project: projectName.get(r.projectId) ?? '',
    trigger: r.trigger,
    status: r.status,
    rawStatus: r.rawStatus,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    defectsOpen: r.defectsTotal - accepted(r),
    defectsAccepted: accepted(r),
    signedOff: signedOff(r),
  }));

  return {
    range: { from: from.toISOString(), to: to.toISOString() },
    latest,
    statusOverTime,
    defectsOverTime,
    topFailingChecks,
    runsList,
    runsTotal: runs.length,
  };
}
export type ViewData = Awaited<ReturnType<typeof viewData>>;

/** CSV of widget 1 or widget 5 (P2 §5.4). */
export function viewCsv(data: ViewData, widget: 'latestStatus' | 'runsList'): string {
  const line = (cells: (string | number | null)[]) => cells.map(csvField).join(',') + '\r\n';
  if (widget === 'latestStatus') {
    return (
      line(['project', 'last_run_started_at', 'status', 'defects_open', 'defects_accepted', 'signed_off']) +
      data.latest.map((l) => line([l.project, l.startedAt, l.status, l.defectsOpen, l.defectsAccepted, l.signedOff === null ? null : l.signedOff ? 'yes' : 'no'])).join('')
    );
  }
  return (
    line(['project', 'run_id', 'trigger', 'status', 'original_status', 'started_at', 'finished_at', 'defects_open', 'defects_accepted', 'signed_off']) +
    data.runsList.map((r) => line([r.project, r.id, r.trigger, r.status, r.rawStatus, r.startedAt, r.finishedAt, r.defectsOpen, r.defectsAccepted, r.signedOff ? 'yes' : 'no'])).join('')
  );
}

/**
 * A view's live data as `actor` may see it: Report Readers silently get only their assigned
 * projects (P2 §5.4), reported as "Showing N of M projects".
 */
export async function viewForActor(actor: Actor, scope: ViewScope, opts: { runsLimit?: number } = {}) {
  const view = await getView(scope.viewId);
  if (!view.definition) throw new ServiceError(409, 'INVALID_DEFINITION', 'This view has an invalid definition; edit and save it again');
  const all = await viewProjects(scope.buId, view.definition);
  const visible = all.filter((p) => can(actor, 'report:read', { buId: scope.buId, archived: scope.archived, projectId: p.id }));
  const data = await viewData(view.definition, visible, opts);
  return { view, data, projects: { shown: visible.length, total: all.length } };
}
