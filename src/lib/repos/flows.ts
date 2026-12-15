import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { parseFlow } from '@/lib/flows/parse';
import type { FlowDefinition, FlowIssue } from '@/lib/flows/types';
import { ServiceError } from '@/lib/projects/errors';
import { actorFields, audit, type AuditCtx } from './audit';
import type { FlowScope, ProjectScope } from './scope';

/**
 * Flow definitions (SPEC_FLOW_HEALTH §1, §2): a project asset like a rule set, versioned. The definition's
 * name is its YAML `flow` id, unique in the project, and it cannot change (instances are stored under it).
 * Callers have checked `flow:edit` on the project. Every change is audited in its transaction (FH §8).
 */

export function parseFlowOrThrow(yaml: string): { flow: FlowDefinition; warnings: FlowIssue[] } {
  const r = parseFlow(yaml);
  if (!r.ok) throw new ServiceError(422, 'VALIDATION', `The flow has ${r.errors.length} error${r.errors.length === 1 ? '' : 's'}`, { errors: r.errors, warnings: r.warnings });
  return { flow: r.flow, warnings: r.warnings };
}

/** Flow definitions of a project, with YAML (the monitor wizard validates against it in the browser). */
export async function listFlowDefinitions(projectId: string) {
  return prisma.flowDefinition.findMany({ where: { projectId }, orderBy: { name: 'asc' }, select: { id: true, name: true, version: true, yaml: true } });
}

/** The project's type (FH C1): flows, triage and readiness are for parallel environment projects. */
export async function projectType(projectId: string) {
  return (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { type: true } })).type;
}

/** Flows tab (FH §7): id, label, stages, version, monitors using each, tracked instances. */
export async function listFlowsForPanel(projectId: string) {
  const rows = await prisma.flowDefinition.findMany({
    where: { projectId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, version: true, parsed: true, updatedAt: true, monitors: { select: { id: true, name: true }, orderBy: { name: 'asc' } } },
  });
  return rows.map((r) => {
    const f = r.parsed as unknown as Partial<FlowDefinition> | null;
    return {
      id: r.id,
      name: r.name,
      label: f?.label ?? r.name,
      stages: (f?.stages ?? []).filter((s) => s.enabled).length,
      version: r.version,
      usedBy: r.monitors,
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

/**
 * Problems of the flow against each monitor that uses it (§2.6: checks it names that the monitor's query set
 * lacks, `compare: true` without a rule set), as warnings prefixed with the monitor's name. Saving still
 * works: the monitor refuses to run until it is fixed, like a rule set naming an unknown check.
 */
async function monitorWarnings(flowDefinitionId: string | null, yaml: string): Promise<FlowIssue[]> {
  if (!flowDefinitionId) return [];
  const monitors = await prisma.monitor.findMany({
    where: { flowDefinitionId },
    orderBy: { name: 'asc' },
    select: { name: true, ruleSetId: true, querySet: { select: { checks: { where: { disabled: false }, select: { name: true } } } } },
  });
  const out: FlowIssue[] = [];
  const plain = parseFlow(yaml);
  const seen = new Set([...(plain.ok ? [] : plain.errors), ...plain.warnings].map((i) => i.message));
  for (const m of monitors) {
    const r = parseFlow(yaml, { checkNames: m.querySet.checks.map((c) => c.name), hasRuleSet: m.ruleSetId !== null });
    for (const i of [...(r.ok ? [] : r.errors), ...r.warnings]) {
      if (!seen.has(i.message)) out.push({ severity: 'warning', message: `Monitor "${m.name}": ${i.message}`, line: i.line });
    }
  }
  return out;
}

/** `POST /api/flows/validate`: parse errors and warnings, plus the warnings against the monitors of `flowDefinitionId`. */
export async function validateFlowYaml(yaml: string, flowDefinitionId: string | null) {
  const r = parseFlow(yaml);
  const context = r.ok ? await monitorWarnings(flowDefinitionId, yaml) : [];
  return r.ok ? { ok: true, errors: [], warnings: [...r.warnings, ...context], stages: r.flow.stages.length } : { ok: false, errors: r.errors, warnings: r.warnings };
}

export async function getFlowDefinition(flowDefinitionId: string) {
  const f = await prisma.flowDefinition.findUniqueOrThrow({
    where: { id: flowDefinitionId },
    select: {
      id: true,
      projectId: true,
      name: true,
      yaml: true,
      version: true,
      updatedAt: true,
      monitors: { select: { id: true, name: true }, orderBy: { name: 'asc' } },
      _count: { select: { versions: true } },
    },
  });
  const instances = await prisma.flowInstance.count({ where: { projectId: f.projectId, flowName: f.name } });
  const parsed = parseFlow(f.yaml);
  return {
    id: f.id,
    projectId: f.projectId,
    name: f.name,
    yaml: f.yaml,
    version: f.version,
    usedBy: f.monitors,
    instances,
    updatedAt: f.updatedAt.toISOString(),
    warnings: parsed.ok ? [...parsed.warnings, ...(await monitorWarnings(f.id, f.yaml))] : parsed.warnings,
  };
}

export async function listFlowVersions(flowDefinitionId: string) {
  const versions = await prisma.flowDefinitionVersion.findMany({ where: { flowDefinitionId }, orderBy: { version: 'desc' } });
  const ids = [...new Set(versions.map((v) => v.authorUserId).filter((x): x is string => Boolean(x)))];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return versions.map((v) => ({
    version: v.version,
    yaml: v.yaml,
    changeNote: v.changeNote,
    author: v.authorUserId ? { id: v.authorUserId, name: names.get(v.authorUserId) ?? 'Deleted user' } : null,
    createdAt: v.createdAt.toISOString(),
  }));
}

const nameTaken = (e: unknown) => (e as { code?: string })?.code === 'P2002';

async function requireParallel(projectId: string) {
  if ((await projectType(projectId)) !== 'PARALLEL_ENVIRONMENT') {
    throw new ServiceError(409, 'NOT_PARALLEL_PROJECT', 'Flows are for parallel environment projects. A System Admin can change the project type in Settings.');
  }
}

export async function createFlowDefinition(scope: ProjectScope, input: { yaml: string; changeNote?: string | null }, by: AuditCtx) {
  const { flow, warnings } = parseFlowOrThrow(input.yaml);
  await requireParallel(scope.projectId);
  try {
    const row = await prisma.$transaction(async (tx) => {
      const created = await tx.flowDefinition.create({
        data: {
          projectId: scope.projectId,
          name: flow.flow,
          yaml: input.yaml,
          parsed: flow as unknown as Prisma.InputJsonValue,
          version: 1,
          versions: { create: { version: 1, yaml: input.yaml, changeNote: input.changeNote ?? null, authorUserId: actorFields(by.actor).actorUserId } },
        },
        select: { id: true },
      });
      await audit(tx, {
        ...by,
        action: 'flowDefinition.created',
        buId: scope.buId,
        target: { type: 'flowDefinition', id: created.id, label: `${scope.projectName} / ${flow.flow}` },
        details: { version: 1, changeNote: input.changeNote ?? null, stages: flow.stages.length },
      });
      return created;
    });
    return { id: row.id, name: flow.flow, version: 1, warnings };
  } catch (e) {
    if (nameTaken(e)) throw new ServiceError(409, 'FLOW_NAME_TAKEN', `A flow named "${flow.flow}" already exists in the project`);
    throw e;
  }
}

/** A new version of the YAML. Monitors pick it up on their next run (the run snapshots the definition). */
export async function updateFlowDefinition(scope: ProjectScope, flowDefinitionId: string, input: { yaml: string; changeNote?: string | null }, by: AuditCtx) {
  const { flow, warnings } = parseFlowOrThrow(input.yaml);
  return prisma.$transaction(async (tx) => {
    const before = await tx.flowDefinition.findFirst({ where: { id: flowDefinitionId, projectId: scope.projectId }, select: { name: true, version: true } });
    if (!before) throw new ServiceError(404, 'NOT_FOUND', 'Flow definition not found');
    if (before.name !== flow.flow) throw new ServiceError(422, 'FLOW_RENAME', `The flow id cannot change ("${before.name}"): its orders are tracked under it. Create a new flow instead.`);
    const version = before.version + 1;
    await tx.flowDefinition.update({
      where: { id: flowDefinitionId },
      data: { yaml: input.yaml, parsed: flow as unknown as Prisma.InputJsonValue, version, versions: { create: { version, yaml: input.yaml, changeNote: input.changeNote ?? null, authorUserId: actorFields(by.actor).actorUserId } } },
    });
    await audit(tx, {
      ...by,
      action: 'flowDefinition.updated',
      buId: scope.buId,
      target: { type: 'flowDefinition', id: flowDefinitionId, label: `${scope.projectName} / ${flow.flow}` },
      details: { version, changeNote: input.changeNote ?? null },
    });
    return { id: flowDefinitionId, version, warnings: [...warnings, ...(await monitorWarnings(flowDefinitionId, input.yaml))] };
  });
}

/**
 * Delete a flow definition (FH §8 `flowDefinition.deleted`). Refused while monitors use it or orders are
 * tracked under it: instances never disappear without a recorded reason (CLAUDE.md flow rules).
 */
export async function deleteFlowDefinition(scope: FlowScope, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const usedBy = await tx.monitor.findMany({ where: { flowDefinitionId: scope.flowDefinitionId }, select: { name: true }, orderBy: { name: 'asc' } });
    if (usedBy.length) {
      throw new ServiceError(409, 'FLOW_IN_USE', `Used by ${usedBy.length} monitor${usedBy.length === 1 ? '' : 's'}: ${usedBy.map((m) => m.name).join(', ')}`, { monitors: usedBy.map((m) => m.name) });
    }
    const tracked = await tx.flowInstance.count({ where: { projectId: scope.projectId, flowName: scope.flowName } });
    if (tracked) throw new ServiceError(409, 'FLOW_TRACKS_INSTANCES', `${tracked} order${tracked === 1 ? ' is' : 's are'} tracked under this flow; it cannot be deleted`);
    const f = await tx.flowDefinition.delete({ where: { id: scope.flowDefinitionId }, select: { version: true } });
    await audit(tx, {
      ...by,
      action: 'flowDefinition.deleted',
      buId: scope.buId,
      target: { type: 'flowDefinition', id: scope.flowDefinitionId, label: `${scope.projectName} / ${scope.flowName}` },
      details: { version: f.version },
    });
  });
}
