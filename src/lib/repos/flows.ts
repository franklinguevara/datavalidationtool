import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { parseFlow } from '@/lib/flows/parse';
import type { FlowDefinition, FlowIssue } from '@/lib/flows/types';
import { ServiceError } from '@/lib/projects/errors';
import { actorFields, audit, type AuditCtx } from './audit';
import type { ProjectScope } from './scope';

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

const nameTaken = (e: unknown) => (e as { code?: string })?.code === 'P2002';

export async function createFlowDefinition(scope: ProjectScope, input: { yaml: string; changeNote?: string | null }, by: AuditCtx) {
  const { flow, warnings } = parseFlowOrThrow(input.yaml);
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
    return { id: flowDefinitionId, version, warnings };
  });
}
