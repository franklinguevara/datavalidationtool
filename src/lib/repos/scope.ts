import 'server-only';
import type { Actor, Scope } from '@/lib/authz/can';
import { NotFoundError, requirePermission } from '@/lib/authz/errors';
import type { Permission } from '@/lib/authz/permissions';
import { prisma } from '@/lib/db';

/**
 * P2 §4 rule 2: resolve the BU (and project) of any resource from the database, never from the
 * client. Every resolver returns null when the record does not exist; `authorize` turns null into
 * 404, exactly like "outside your reach".
 */
export type ResolvedScope = Scope & { buId: string; buSlug: string; archived: boolean };
export type ProjectScope = ResolvedScope & { projectId: string; projectName: string };
export type RunScope = ProjectScope & { runId: string; deleted: boolean };
export type CheckResultScope = RunScope & { checkResultId: string; checkName: string };

const BU_SELECT = { id: true, slug: true, archivedAt: true } as const;

function bu(b: { id: string; slug: string; archivedAt: Date | null }): ResolvedScope {
  return { buId: b.id, buSlug: b.slug, archived: b.archivedAt !== null };
}

export async function buScopeById(buId: string): Promise<ResolvedScope | null> {
  const b = await prisma.businessUnit.findUnique({ where: { id: buId }, select: BU_SELECT });
  return b ? bu(b) : null;
}

export async function buScopeBySlug(slug: string): Promise<ResolvedScope | null> {
  const b = await prisma.businessUnit.findUnique({ where: { slug }, select: BU_SELECT });
  return b ? bu(b) : null;
}

export async function projectScope(projectId: string): Promise<ProjectScope | null> {
  const p = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, name: true, bu: { select: BU_SELECT } },
  });
  return p ? { ...bu(p.bu), projectId: p.id, projectName: p.name } : null;
}

export async function runScope(runId: string): Promise<RunScope | null> {
  const r = await prisma.run.findUnique({
    where: { id: runId },
    select: { id: true, deletedAt: true, project: { select: { id: true, name: true, bu: { select: BU_SELECT } } } },
  });
  if (!r) return null;
  return { ...bu(r.project.bu), projectId: r.project.id, projectName: r.project.name, runId: r.id, deleted: r.deletedAt !== null };
}

export async function checkResultScope(checkResultId: string): Promise<CheckResultScope | null> {
  const c = await prisma.checkResult.findUnique({
    where: { id: checkResultId },
    select: {
      id: true,
      checkName: true,
      run: { select: { id: true, deletedAt: true, project: { select: { id: true, name: true, bu: { select: BU_SELECT } } } } },
    },
  });
  if (!c) return null;
  const p = c.run.project;
  return {
    ...bu(p.bu),
    projectId: p.id,
    projectName: p.name,
    runId: c.run.id,
    deleted: c.run.deletedAt !== null,
    checkResultId: c.id,
    checkName: c.checkName,
  };
}

/**
 * The single authorization step for a resolved resource: 404 when it does not exist, is outside the
 * actor's reach or is a soft-deleted report (unless `includeDeleted`), 403 when visible but not allowed.
 */
/** Monitors & rules (MR §1): project assets resolve to their project, like runs (P2 §4 rule 2). */
export type MonitorScope = ProjectScope & { monitorId: string; monitorName: string };
export type ConnectionScope = ProjectScope & { connectionId: string; connectionName: string | null };
export type QuerySetScope = ProjectScope & { querySetId: string; querySetName: string };
export type RuleSetScope = ProjectScope & { ruleSetId: string; ruleSetName: string };
export type SuggestionScope = ProjectScope & { suggestionId: string };

const PROJECT_SELECT = { select: { id: true, name: true, bu: { select: BU_SELECT } } } as const;
const ofProject = (p: { id: string; name: string; bu: { id: string; slug: string; archivedAt: Date | null } }): ProjectScope => ({
  ...bu(p.bu),
  projectId: p.id,
  projectName: p.name,
});

export async function monitorScope(monitorId: string): Promise<MonitorScope | null> {
  const m = await prisma.monitor.findUnique({ where: { id: monitorId }, select: { id: true, name: true, project: PROJECT_SELECT } });
  return m ? { ...ofProject(m.project), monitorId: m.id, monitorName: m.name } : null;
}

export async function connectionScope(connectionId: string): Promise<ConnectionScope | null> {
  const c = await prisma.connection.findUnique({ where: { id: connectionId }, select: { id: true, name: true, project: PROJECT_SELECT } });
  return c ? { ...ofProject(c.project), connectionId: c.id, connectionName: c.name } : null;
}

export async function querySetScope(querySetId: string): Promise<QuerySetScope | null> {
  const q = await prisma.querySet.findUnique({ where: { id: querySetId }, select: { id: true, name: true, project: PROJECT_SELECT } });
  return q ? { ...ofProject(q.project), querySetId: q.id, querySetName: q.name } : null;
}

export async function ruleSetScope(ruleSetId: string): Promise<RuleSetScope | null> {
  const r = await prisma.ruleSet.findUnique({ where: { id: ruleSetId }, select: { id: true, name: true, project: PROJECT_SELECT } });
  return r ? { ...ofProject(r.project), ruleSetId: r.id, ruleSetName: r.name } : null;
}

export async function suggestionScope(suggestionId: string): Promise<SuggestionScope | null> {
  const s = await prisma.ruleSuggestion.findUnique({ where: { id: suggestionId }, select: { id: true, project: PROJECT_SELECT } });
  return s ? { ...ofProject(s.project), suggestionId: s.id } : null;
}

export type FlowScope = ProjectScope & { flowDefinitionId: string; flowName: string };
export type FlowInstanceScope = ProjectScope & { instanceId: string; flowKey: string };

export async function flowScope(flowDefinitionId: string): Promise<FlowScope | null> {
  const f = await prisma.flowDefinition.findUnique({ where: { id: flowDefinitionId }, select: { id: true, name: true, project: PROJECT_SELECT } });
  return f ? { ...ofProject(f.project), flowDefinitionId: f.id, flowName: f.name } : null;
}

export async function flowInstanceScope(instanceId: string): Promise<FlowInstanceScope | null> {
  const i = await prisma.flowInstance.findUnique({ where: { id: instanceId }, select: { id: true, flowKey: true, project: PROJECT_SELECT } });
  return i ? { ...ofProject(i.project), instanceId: i.id, flowKey: i.flowKey } : null;
}

export type CommentScope = CheckResultScope & { commentId: string; authorId: string; createdAt: Date; deleted: boolean };

/** A comment's scope comes from its check result's run (P2 §4 rule 2). */
export async function commentScope(commentId: string): Promise<CommentScope | null> {
  const c = await prisma.defectComment.findUnique({ where: { id: commentId }, select: { id: true, checkResultId: true, authorId: true, createdAt: true, deletedAt: true } });
  if (!c) return null;
  const cr = await checkResultScope(c.checkResultId);
  if (!cr) return null;
  // A deleted comment counts as deleted; so does a comment on a deleted run.
  return { ...cr, commentId: c.id, authorId: c.authorId, createdAt: c.createdAt, deleted: cr.deleted || c.deletedAt !== null };
}

export type ViewScope = ResolvedScope & { viewId: string; viewName: string; visibility: 'PRIVATE' | 'BU'; createdById: string };

/**
 * A saved view as `viewerId` may see it: a PRIVATE view of someone else does not exist for them
 * (404 for everyone but its creator, System Admins included).
 */
export async function viewScope(viewId: string, viewerId: string | null): Promise<ViewScope | null> {
  const v = await prisma.savedView.findUnique({ where: { id: viewId }, select: { id: true, name: true, visibility: true, createdById: true, bu: { select: BU_SELECT } } });
  if (!v || (v.visibility === 'PRIVATE' && v.createdById !== viewerId)) return null;
  return { ...bu(v.bu), viewId: v.id, viewName: v.name, visibility: v.visibility, createdById: v.createdById };
}

export function authorize<S extends ResolvedScope>(
  actor: Actor,
  permission: Permission,
  scope: S | null,
  opts: { includeDeleted?: boolean } = {},
): S {
  if (!scope) throw new NotFoundError();
  if ('deleted' in scope && scope.deleted && !opts.includeDeleted) throw new NotFoundError();
  requirePermission(actor, permission, scope);
  return scope;
}

/** For BU-less utility endpoints: the permission held in at least one BU (or as System Admin). */
export function holdsAnywhere(actor: Actor, permission: Permission, buIds: Iterable<string> = actor.memberships.keys()): boolean {
  if (actor.isSystemAdmin) return true;
  for (const buId of buIds) {
    if (requireSafe(actor, permission, buId)) return true;
  }
  return false;
}

function requireSafe(actor: Actor, permission: Permission, buId: string): boolean {
  try {
    requirePermission(actor, permission, { buId });
    return true;
  } catch {
    return false;
  }
}
