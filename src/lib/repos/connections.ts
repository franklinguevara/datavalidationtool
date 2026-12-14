import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { toConnectionDto, type ConnectionDto } from '@/lib/projects/dto';
import { notFound, ServiceError } from '@/lib/projects/errors';
import { slotUsage } from '@/lib/runs/connection-slots';
import type { WorkspaceConnectionInput } from '@/lib/validation/connection';
import { audit, diff, type AuditCtx } from './audit';
import { AUDITED_CONNECTION_COLUMNS, connectionData, pick, SECRET_COLUMNS } from './projects';
import type { ConnectionScope, ProjectScope } from './scope';

/**
 * Project-level connections (SPEC_MONITORS_AND_RULES §1, §3, §12.2; D-127). A connection is entered once
 * and shared by monitors. Responses never carry secrets (`has*` flags only); audit details show secrets
 * only as changed.
 */

export interface WorkspaceConnectionDto extends ConnectionDto {
  usedBy: { id: string; name: string }[];
}

const USED_BY = {
  sourceOfMonitors: { select: { id: true, name: true } },
  targetOfMonitors: { select: { id: true, name: true } },
} as const;

function usedBy(c: { sourceOfMonitors: { id: string; name: string }[]; targetOfMonitors: { id: string; name: string }[] }) {
  const all = new Map([...c.sourceOfMonitors, ...c.targetOfMonitors].map((m) => [m.id, m]));
  return [...all.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function maxConcurrency(requested: number): number {
  const cap = env().DVT_MAX_CONNECTION_CONCURRENCY;
  if (requested > cap) throw new ServiceError(400, 'VALIDATION_ERROR', `At most ${cap} queries at once per connection on this server`);
  return requested;
}

const nameTaken = (e: unknown) => (e as { code?: string })?.code === 'P2002';

export async function listConnections(projectId: string): Promise<WorkspaceConnectionDto[]> {
  const rows = await prisma.connection.findMany({ where: { projectId }, orderBy: [{ name: 'asc' }, { label: 'asc' }], include: USED_BY });
  return rows.map((c) => ({ ...toConnectionDto(c), usedBy: usedBy(c) }));
}

export async function getConnection(connectionId: string): Promise<WorkspaceConnectionDto | null> {
  const c = await prisma.connection.findUnique({ where: { id: connectionId }, include: USED_BY });
  return c ? { ...toConnectionDto(c), usedBy: usedBy(c) } : null;
}

/** Live slots (§3): which slots are in use, by whom, and how many queries wait. */
export async function connectionSlots(connectionId: string) {
  const u = await slotUsage(connectionId);
  return {
    limit: u.limit,
    inUse: u.inUse.map((s) => ({ slot: s.slot, label: s.label, checkName: s.checkName, since: s.since?.toISOString() ?? null })),
    waiting: u.waiting,
  };
}

/** Saved connection row (encrypted secrets) for "Test connection" with blank-keeps-stored secrets. */
export function storedConnectionById(connectionId: string) {
  return prisma.connection.findUnique({ where: { id: connectionId } });
}

export async function createConnection(scope: ProjectScope, input: WorkspaceConnectionInput, by: AuditCtx): Promise<{ id: string }> {
  const max = maxConcurrency(input.maxConcurrentQueries);
  const data = connectionData({ ...input.connection, label: input.connection.label || input.name }, null, input.lastTest);
  try {
    return await prisma.$transaction(async (tx) => {
      const c = await tx.connection.create({ data: { ...data, projectId: scope.projectId, name: input.name, maxConcurrentQueries: max }, select: { id: true } });
      await audit(tx, {
        ...by,
        action: 'connection.created',
        buId: scope.buId,
        target: { type: 'connection', id: c.id, label: `${scope.projectName} / ${input.name}` },
        details: {
          name: input.name,
          engine: data.engine,
          host: data.host,
          database: data.database,
          maxConcurrentQueries: max,
          secrets: SECRET_COLUMNS.filter((k) => data[k] !== null),
        },
      });
      return c;
    });
  } catch (e) {
    if (nameTaken(e)) throw new ServiceError(409, 'CONNECTION_NAME_TAKEN', 'A connection with this name already exists in the project');
    throw e;
  }
}

export async function updateWorkspaceConnection(scope: ConnectionScope, input: WorkspaceConnectionInput, by: AuditCtx): Promise<void> {
  const max = maxConcurrency(input.maxConcurrentQueries);
  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.connection.findUnique({ where: { id: scope.connectionId } });
      if (!existing) throw notFound('Connection');
      const data = connectionData({ ...input.connection, label: input.connection.label || input.name }, existing.role, input.lastTest, existing);
      await tx.connection.update({ where: { id: existing.id }, data: { ...data, name: input.name, maxConcurrentQueries: max } });
      const before = { ...pick(existing, AUDITED_CONNECTION_COLUMNS), name: existing.name, maxConcurrentQueries: existing.maxConcurrentQueries };
      const after = { ...pick(data, AUDITED_CONNECTION_COLUMNS), name: input.name, maxConcurrentQueries: max };
      await audit(tx, {
        ...by,
        action: 'connection.updated',
        buId: scope.buId,
        target: { type: 'connection', id: existing.id, label: `${scope.projectName} / ${input.name}` },
        details: { changes: diff(before, after, SECRET_COLUMNS) } as Prisma.InputJsonValue,
      });
    });
  } catch (e) {
    if (nameTaken(e)) throw new ServiceError(409, 'CONNECTION_NAME_TAKEN', 'A connection with this name already exists in the project');
    throw e;
  }
}

/** §12.2 "delete blocked if used": 409 while a monitor uses it. Runs keep their snapshot of it. */
export async function deleteConnection(scope: ConnectionScope, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const c = await tx.connection.findUnique({ where: { id: scope.connectionId }, include: USED_BY });
    if (!c) throw notFound('Connection');
    const users = usedBy(c);
    if (users.length) {
      throw new ServiceError(409, 'CONNECTION_IN_USE', `Used by ${users.length} monitor${users.length === 1 ? '' : 's'}: ${users.map((m) => m.name).join(', ')}`, {
        monitors: users.map((m) => m.name),
      });
    }
    await tx.connection.delete({ where: { id: c.id } });
    await audit(tx, {
      ...by,
      action: 'connection.deleted',
      buId: scope.buId,
      target: { type: 'connection', id: c.id, label: `${scope.projectName} / ${c.name ?? c.label}` },
      details: { name: c.name, engine: c.engine, host: c.host, database: c.database },
    });
  });
}
