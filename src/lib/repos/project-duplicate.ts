import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { notFound, ServiceError } from '@/lib/projects/errors';
import { actorFields, audit, type AuditCtx } from './audit';

function omit<T extends object, K extends keyof T>(o: T, keys: readonly K[]): Omit<T, K> {
  const copy = { ...o };
  for (const k of keys) delete copy[k];
  return copy;
}

/** Nullable JSON columns need `DbNull`, not `null`, on create. */
const json = (v: Prisma.JsonValue | null): Prisma.InputJsonValue | typeof Prisma.DbNull => (v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue));

/**
 * Duplicate a project into the same BU (BUILD_PLAN Phase 7, D-143): settings, connections (secrets stay
 * encrypted and are copied as stored, never decrypted), query sets with their checks, rule sets, flow
 * definitions, business calendar and monitors with their "run after" links. Each copied asset starts a new
 * history at version 1 from the source's current version. Copied monitors are **disabled**, so the copy
 * never queries a database until someone turns a monitor on. Not copied: runs, decisions, suggestions,
 * tracked flow instances, Reader assignments, connection test results. One `project.duplicated` event.
 */
export async function duplicateProject(sourceId: string, name: string, by: AuditCtx): Promise<{ id: string }> {
  const authorUserId = actorFields(by.actor).actorUserId;
  try {
    return await prisma.$transaction(async (tx) => {
      const src = await tx.project.findUnique({
        where: { id: sourceId },
        include: {
          connections: true,
          querySets: { include: { checks: true } },
          ruleSets: true,
          flowDefinitions: true,
          businessCalendar: true,
          monitors: { include: { upstream: true } },
        },
      });
      if (!src) throw notFound();

      const p = await tx.project.create({
        data: {
          buId: src.buId,
          name,
          description: src.description,
          timezone: src.timezone,
          type: src.type,
          readinessYaml: src.readinessYaml,
          triageDelayed: src.triageDelayed,
        },
        select: { id: true },
      });
      const projectId = p.id;

      if (src.businessCalendar) {
        const c = src.businessCalendar;
        await tx.businessCalendar.create({ data: { projectId, holidays: json(c.holidays) as Prisma.InputJsonValue, workdays: json(c.workdays) as Prisma.InputJsonValue, timezone: c.timezone } });
      }

      const connIds = new Map<string, string>();
      for (const c of src.connections) {
        const rest = omit(c, ['id', 'projectId', 'createdAt', 'updatedAt', 'lastTestedAt', 'lastTestOk', 'lastTestMessage', 'options']);
        const row = await tx.connection.create({ data: { ...rest, projectId, options: json(c.options) }, select: { id: true } });
        connIds.set(c.id, row.id);
      }

      const qsIds = new Map<string, string>();
      for (const q of src.querySets) {
        const row = await tx.querySet.create({
          data: {
            projectId,
            name: q.name,
            description: q.description,
            sourceFileName: q.sourceFileName,
            sourceFile: q.sourceFile,
            targetFileName: q.targetFileName,
            targetFile: q.targetFile,
            version: 1,
            firstUsedEngines: json(q.firstUsedEngines),
          },
          select: { id: true },
        });
        qsIds.set(q.id, row.id);
        if (q.checks.length) {
          await tx.check.createMany({
            data: q.checks.map((c) => ({ ...omit(c, ['id', 'projectId', 'querySetId']), projectId, querySetId: row.id })),
          });
        }
        const current = await tx.querySetVersion.findUnique({ where: { querySetId_version: { querySetId: q.id, version: q.version } }, select: { parsedChecks: true } });
        await tx.querySetVersion.create({
          data: { querySetId: row.id, version: 1, sourceFile: q.sourceFile, targetFile: q.targetFile, parsedChecks: (current?.parsedChecks ?? []) as Prisma.InputJsonValue, authorUserId },
        });
      }

      const rsIds = new Map<string, string>();
      for (const r of src.ruleSets) {
        const row = await tx.ruleSet.create({
          data: { projectId, name: r.name, description: r.description, yaml: r.yaml, parsed: r.parsed as Prisma.InputJsonValue, version: 1 },
          select: { id: true },
        });
        rsIds.set(r.id, row.id);
        await tx.ruleSetVersion.create({ data: { ruleSetId: row.id, version: 1, yaml: r.yaml, changeNote: `Copied from ${src.name} v${r.version}`, authorUserId } });
      }

      const flowIds = new Map<string, string>();
      for (const f of src.flowDefinitions) {
        const row = await tx.flowDefinition.create({
          data: { projectId, name: f.name, yaml: f.yaml, parsed: f.parsed as Prisma.InputJsonValue, version: 1 },
          select: { id: true },
        });
        flowIds.set(f.id, row.id);
        await tx.flowDefinitionVersion.create({ data: { flowDefinitionId: row.id, version: 1, yaml: f.yaml, changeNote: `Copied from ${src.name} v${f.version}`, authorUserId } });
      }

      const monIds = new Map<string, string>();
      const mapped = (m: Map<string, string>, id: string | null) => (id === null ? null : m.get(id)!);
      for (const m of src.monitors) {
        const row = await tx.monitor.create({
          data: {
            projectId,
            name: m.name,
            description: m.description,
            sourceConnectionId: mapped(connIds, m.sourceConnectionId)!,
            targetConnectionId: mapped(connIds, m.targetConnectionId)!,
            bridgeConnectionId: mapped(connIds, m.bridgeConnectionId),
            querySetId: mapped(qsIds, m.querySetId)!,
            ruleSetId: mapped(rsIds, m.ruleSetId),
            flowDefinitionId: mapped(flowIds, m.flowDefinitionId),
            checkSelection: m.checkSelection as Prisma.InputJsonValue,
            enabled: false,
            scheduleType: m.scheduleType,
            scheduleConfig: json(m.scheduleConfig),
            cronExpressions: m.cronExpressions,
            timezone: m.timezone,
            windowMode: m.windowMode,
            windowConfig: json(m.windowConfig),
            freshnessConfig: json(m.freshnessConfig),
            keepMatchedKeys: m.keepMatchedKeys,
          },
          select: { id: true },
        });
        monIds.set(m.id, row.id);
      }
      const links = src.monitors.flatMap((m) => m.upstream.map((l) => ({ upstreamId: monIds.get(l.upstreamId)!, downstreamId: monIds.get(m.id)!, condition: l.condition })));
      if (links.length) await tx.monitorLink.createMany({ data: links });

      await audit(tx, {
        ...by,
        action: 'project.duplicated',
        buId: src.buId,
        target: { type: 'project', id: projectId, label: name },
        details: {
          from: { projectId: src.id, name: src.name },
          connections: src.connections.length,
          querySets: src.querySets.length,
          ruleSets: src.ruleSets.length,
          flowDefinitions: src.flowDefinitions.length,
          monitors: src.monitors.length,
          monitorsDisabled: true,
        },
      });
      return { id: projectId };
    });
  } catch (e) {
    if ((e as { code?: string })?.code === 'P2002') throw new ServiceError(409, 'NAME_TAKEN', `A project named "${name}" already exists`);
    throw e;
  }
}
