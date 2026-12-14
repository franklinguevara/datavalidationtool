import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { notFound, ServiceError } from '@/lib/projects/errors';
import { pairStoredFiles, type StoredPairing } from '@/lib/projects/pairing';
import type { PairedCheck } from '@/lib/sql-parser';
import type { QuerySetCreateInput, QuerySetUpdateInput } from '@/lib/validation/project';
import { usesWindow } from '@/lib/windows';
import { actorFields, audit, type AuditCtx } from './audit';
import type { ProjectScope, QuerySetScope } from './scope';

/**
 * Query sets (SPEC_MONITORS_AND_RULES §4.1, D-127): a pair of checks files parsed and paired as in SPEC §5,
 * shared by monitors. Every file change writes the next `QuerySetVersion` (files + parsed checks + author)
 * and replaces the set's checks. Audit details carry file names, SHA-free counts and versions, never SQL.
 */

const MONITORS = { select: { id: true, name: true, syncFromProject: true }, orderBy: { name: 'asc' as const } } as const;

/** Raises 400 with line-numbered details when a file does not parse or the files do not pair. */
function assertPairs(p: StoredPairing): void {
  const parse = [...p.source.errors.map((e) => ({ side: 'SOURCE', ...e })), ...(p.target?.errors ?? []).map((e) => ({ side: 'TARGET', ...e }))];
  if (parse.length) throw new ServiceError(400, 'SQL_PARSE_ERRORS', 'The queries file has errors', parse);
  if (p.pairing.errors.length) throw new ServiceError(400, 'PAIRING_ERRORS', 'Source and target checks do not pair', p.pairing.errors);
  if (!p.pairing.checks.length) throw new ServiceError(400, 'VALIDATION_ERROR', 'The queries file has no checks');
}

function checkRows(projectId: string, querySetId: string, checks: PairedCheck[]) {
  return checks.map((c) => ({
    projectId,
    querySetId,
    name: c.name,
    description: c.description,
    sourceSql: c.sourceSql,
    targetSql: c.targetSql,
    keyColumns: c.keyColumns,
    ignoreColumns: c.ignoreColumns,
    tolerance: c.tolerance,
    caseInsensitive: c.caseInsensitive,
    trim: c.trim,
    disabled: c.disabled,
    sortOrder: c.sortOrder,
  }));
}

/** What `QuerySetVersion.parsedChecks` stores: enough to list and diff a past version. */
const parsedChecks = (checks: PairedCheck[]) =>
  checks.map((c) => ({ name: c.name, description: c.description, keyColumns: c.keyColumns, sourceSql: c.sourceSql, targetSql: c.targetSql })) as Prisma.InputJsonValue;

const nameTaken = (e: unknown) => (e as { code?: string })?.code === 'P2002';
const taken = () => new ServiceError(409, 'QUERY_SET_NAME_TAKEN', 'A query set with this name already exists in the project');

export async function listQuerySets(projectId: string) {
  const rows = await prisma.querySet.findMany({
    where: { projectId },
    orderBy: { name: 'asc' },
    select: {
      id: true, name: true, description: true, sourceFileName: true, targetFileName: true, version: true, updatedAt: true,
      _count: { select: { checks: true } },
      monitors: MONITORS,
    },
  });
  return rows.map(({ _count, monitors, ...q }) => ({
    ...q,
    updatedAt: q.updatedAt.toISOString(),
    checkCount: _count.checks,
    usedBy: monitors.map((m) => ({ id: m.id, name: m.name })),
  }));
}

export async function getQuerySet(querySetId: string) {
  const q = await prisma.querySet.findUnique({
    where: { id: querySetId },
    include: { checks: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }, monitors: MONITORS },
  });
  if (!q) return null;
  return {
    id: q.id,
    name: q.name,
    description: q.description,
    sourceFileName: q.sourceFileName,
    sourceFile: q.sourceFile,
    targetFileName: q.targetFileName,
    targetFile: q.targetFile,
    version: q.version,
    firstUsedEngines: q.firstUsedEngines,
    updatedAt: q.updatedAt.toISOString(),
    usedBy: q.monitors.map((m) => ({ id: m.id, name: m.name })),
    checks: q.checks.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      sourceSql: c.sourceSql,
      targetSql: c.targetSql,
      keyColumns: c.keyColumns,
      ignoreColumns: c.ignoreColumns,
      tolerance: c.tolerance.toString(),
      caseInsensitive: c.caseInsensitive,
      trim: c.trim,
      usesWindow: usesWindow(c.sourceSql) || usesWindow(c.targetSql),
    })),
  };
}

/** Version history, newest first; `withFiles` includes each version's files (for the diff view). */
export async function listQuerySetVersions(querySetId: string, withFiles = false) {
  const rows = await prisma.querySetVersion.findMany({
    where: { querySetId },
    orderBy: { version: 'desc' },
    select: { version: true, createdAt: true, authorUserId: true, parsedChecks: true, sourceFile: withFiles, targetFile: withFiles },
  });
  const authors = await prisma.user.findMany({
    where: { id: { in: [...new Set(rows.map((r) => r.authorUserId).filter((id): id is string => !!id))] } },
    select: { id: true, name: true },
  });
  const nameOf = new Map(authors.map((a) => [a.id, a.name]));
  return rows.map((r) => ({
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    author: r.authorUserId ? (nameOf.get(r.authorUserId) ?? 'Unknown user') : 'System',
    checkCount: Array.isArray(r.parsedChecks) ? r.parsedChecks.length : 0,
    ...(withFiles ? { sourceFile: r.sourceFile ?? '', targetFile: r.targetFile ?? null } : {}),
  }));
}

export async function createQuerySet(scope: ProjectScope, input: QuerySetCreateInput, by: AuditCtx): Promise<{ id: string }> {
  const target = input.targetFile ?? null;
  const p = pairStoredFiles(input.sourceFile.content, target?.content);
  assertPairs(p);
  try {
    return await prisma.$transaction(async (tx) => {
      const q = await tx.querySet.create({
        data: {
          projectId: scope.projectId,
          name: input.name,
          description: input.description || null,
          sourceFileName: input.sourceFile.fileName,
          sourceFile: input.sourceFile.content,
          targetFileName: target?.fileName ?? null,
          targetFile: target?.content ?? null,
          version: 1,
        },
        select: { id: true },
      });
      await tx.check.createMany({ data: checkRows(scope.projectId, q.id, p.pairing.checks) });
      await tx.querySetVersion.create({
        data: { querySetId: q.id, version: 1, sourceFile: input.sourceFile.content, targetFile: target?.content ?? null, parsedChecks: parsedChecks(p.pairing.checks), authorUserId: actorFields(by.actor).actorUserId },
      });
      await audit(tx, {
        ...by,
        action: 'querySet.created',
        buId: scope.buId,
        target: { type: 'querySet', id: q.id, label: `${scope.projectName} / ${input.name}` },
        details: { name: input.name, sourceFile: input.sourceFile.fileName, targetFile: target?.fileName ?? null, checks: p.pairing.checks.length, version: 1 },
      });
      return q;
    });
  } catch (e) {
    if (nameTaken(e)) throw taken();
    throw e;
  }
}

/**
 * Rename, describe or replace either file. A file change re-parses and re-pairs both files (a bad pair is
 * rejected, nothing saved), bumps the version and replaces the checks. Monitors keep the check names they
 * selected; names no longer in the set are reported. A project-synced Default monitor using the set is
 * detached from the project form so the next run doesn't overwrite the edit (as for rule sets, D-124).
 */
export async function updateQuerySet(scope: QuerySetScope, input: QuerySetUpdateInput, by: AuditCtx) {
  try {
    return await prisma.$transaction(async (tx) => {
      const q = await tx.querySet.findUnique({ where: { id: scope.querySetId }, include: { monitors: MONITORS, checks: { select: { name: true } } } });
      if (!q) throw notFound('Query set');
      const filesChanged = input.sourceFile !== undefined || input.targetFile !== undefined;
      const sourceFileName = input.sourceFile?.fileName ?? q.sourceFileName;
      const sourceFile = input.sourceFile?.content ?? q.sourceFile;
      const targetFileName = input.targetFile === undefined ? q.targetFileName : (input.targetFile?.fileName ?? null);
      const targetFile = input.targetFile === undefined ? q.targetFile : (input.targetFile?.content ?? null);
      const contentChanged = filesChanged && (sourceFile !== q.sourceFile || targetFile !== q.targetFile);
      const version = contentChanged ? q.version + 1 : q.version;

      const changed: string[] = [];
      if (input.name !== undefined && input.name !== q.name) changed.push('name');
      if (input.description !== undefined && (input.description || null) !== q.description) changed.push('description');
      if (sourceFileName !== q.sourceFileName || sourceFile !== q.sourceFile) changed.push('sourceFile');
      if (targetFileName !== q.targetFileName || targetFile !== q.targetFile) changed.push('targetFile');

      let checkCount = q.checks.length;
      let removedChecks: string[] = [];
      if (contentChanged) {
        const p = pairStoredFiles(sourceFile, targetFile);
        assertPairs(p);
        const names = new Set(p.pairing.checks.map((c) => c.name));
        removedChecks = q.checks.map((c) => c.name).filter((n) => !names.has(n));
        await tx.check.deleteMany({ where: { querySetId: q.id } });
        await tx.check.createMany({ data: checkRows(q.projectId, q.id, p.pairing.checks) });
        await tx.querySetVersion.create({
          data: { querySetId: q.id, version, sourceFile, targetFile, parsedChecks: parsedChecks(p.pairing.checks), authorUserId: actorFields(by.actor).actorUserId },
        });
        checkCount = p.pairing.checks.length;
      }
      await tx.querySet.update({
        where: { id: q.id },
        data: {
          name: input.name ?? q.name,
          description: input.description === undefined ? q.description : input.description || null,
          sourceFileName,
          sourceFile,
          targetFileName,
          targetFile,
          version,
        },
      });
      const synced = changed.length ? q.monitors.filter((m) => m.syncFromProject) : [];
      if (synced.length) await tx.monitor.updateMany({ where: { id: { in: synced.map((m) => m.id) } }, data: { syncFromProject: false } });
      if (changed.length) {
        await audit(tx, {
          ...by,
          action: 'querySet.updated',
          buId: scope.buId,
          target: { type: 'querySet', id: q.id, label: `${scope.projectName} / ${input.name ?? q.name}` },
          details: {
            changed,
            version,
            sourceFile: sourceFileName,
            targetFile: targetFileName,
            checks: checkCount,
            removedChecks,
            monitorsAffected: q.monitors.map((m) => m.name),
            monitorsDetachedFromProjectForm: synced.map((m) => m.name),
          },
        });
      }
      return { version, checks: checkCount, removedChecks };
    });
  } catch (e) {
    if (nameTaken(e)) throw taken();
    throw e;
  }
}

/** §4.1: blocked (409) while monitors use it. Past runs keep their snapshot. */
export async function deleteQuerySet(scope: QuerySetScope, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const q = await tx.querySet.findUnique({ where: { id: scope.querySetId }, include: { monitors: MONITORS, _count: { select: { checks: true } } } });
    if (!q) throw notFound('Query set');
    if (q.monitors.length) {
      const n = q.monitors.length;
      throw new ServiceError(409, 'QUERY_SET_IN_USE', `Used by ${n} monitor${n === 1 ? '' : 's'}: ${q.monitors.map((m) => m.name).join(', ')}`, {
        monitors: q.monitors.map((m) => m.name),
      });
    }
    await tx.querySet.delete({ where: { id: q.id } });
    await audit(tx, {
      ...by,
      action: 'querySet.deleted',
      buId: scope.buId,
      target: { type: 'querySet', id: q.id, label: `${scope.projectName} / ${q.name}` },
      details: { name: q.name, version: q.version, checks: q._count.checks },
    });
  });
}
