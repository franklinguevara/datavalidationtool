import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { csvField } from '@/lib/runs/csv';
import { AUDIT_PAGE_SIZE, type AuditQuery } from '@/lib/validation/audit';

/** Reading the audit log (P2 §6). Append-only: there is no update or delete here; retention lives in jobs/maintenance. */

export interface AuditRow {
  id: string;
  occurredAt: string;
  actorType: 'USER' | 'SYSTEM';
  actorUserId: string | null;
  actorLabel: string;
  buId: string | null;
  buName: string | null;
  action: string;
  severity: 'INFO' | 'HIGH';
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  details: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

/** `buId` null = every event (System Admin view); otherwise only that BU's events. */
function where(buId: string | null, q: AuditQuery): Prisma.AuditEventWhereInput {
  return {
    ...(buId ? { buId } : {}),
    ...(q.from || q.to
      ? {
          occurredAt: {
            ...(q.from ? { gte: new Date(`${q.from}T00:00:00.000Z`) } : {}),
            ...(q.to ? { lt: new Date(Date.parse(`${q.to}T00:00:00.000Z`) + 86_400_000) } : {}),
          },
        }
      : {}),
    ...(q.actor ? { actorLabel: { contains: q.actor, mode: 'insensitive' as const } } : {}),
    ...(q.action ? { action: q.action } : {}),
    ...(q.targetType ? { targetType: q.targetType } : {}),
    ...(q.severity ? { severity: q.severity } : {}),
  };
}

type Event = Awaited<ReturnType<typeof prisma.auditEvent.findMany>>[number];

async function toRows(events: Event[]): Promise<AuditRow[]> {
  const buIds = [...new Set(events.map((e) => e.buId).filter((b): b is string => Boolean(b)))];
  const bus = buIds.length ? await prisma.businessUnit.findMany({ where: { id: { in: buIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(bus.map((b) => [b.id, b.name]));
  return events.map((e) => ({ ...e, occurredAt: e.occurredAt.toISOString(), buName: e.buId ? (names.get(e.buId) ?? null) : null }));
}

export async function listAuditEvents(buId: string | null, q: AuditQuery) {
  const w = where(buId, q);
  const [total, events] = await Promise.all([
    prisma.auditEvent.count({ where: w }),
    prisma.auditEvent.findMany({ where: w, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * AUDIT_PAGE_SIZE, take: AUDIT_PAGE_SIZE }),
  ]);
  return { events: await toRows(events), total, page: q.page, pageSize: AUDIT_PAGE_SIZE };
}

/** Distinct actions and target types, for the filter menus. */
export async function auditFilterOptions(buId: string | null) {
  const w = buId ? { buId } : {};
  const [actions, targetTypes] = await Promise.all([
    prisma.auditEvent.findMany({ where: w, distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } }),
    prisma.auditEvent.findMany({ where: { ...w, targetType: { not: null } }, distinct: ['targetType'], select: { targetType: true }, orderBy: { targetType: 'asc' } }),
  ]);
  return { actions: actions.map((a) => a.action), targetTypes: targetTypes.map((t) => t.targetType!) };
}

const CSV_HEADER = ['occurred_at', 'severity', 'action', 'actor_type', 'actor', 'business_unit', 'target_type', 'target_id', 'target', 'details', 'ip', 'user_agent', 'request_id'];
const BATCH = 1000;

/** Streams every matching event as CSV (newest first), in batches. */
export function auditCsv(buId: string | null, q: AuditQuery): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const w = where(buId, q);
  let cursor: string | undefined;
  let started = false;
  return new ReadableStream({
    async pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(enc.encode('﻿' + CSV_HEADER.join(',') + '\r\n'));
        return;
      }
      const batch = await prisma.auditEvent.findMany({
        where: w,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: BATCH,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (!batch.length) {
        controller.close();
        return;
      }
      cursor = batch[batch.length - 1].id;
      const rows = await toRows(batch);
      controller.enqueue(
        enc.encode(
          rows
            .map(
              (r) =>
                [r.occurredAt, r.severity, r.action, r.actorType, r.actorLabel, r.buName ?? r.buId, r.targetType, r.targetId, r.targetLabel, r.details == null ? null : JSON.stringify(r.details), r.ip, r.userAgent, r.requestId]
                  .map((v) => csvField(v ?? null))
                  .join(',') + '\r\n',
            )
            .join(''),
        ),
      );
      if (batch.length < BATCH) controller.close();
    },
  });
}
