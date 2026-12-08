import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import type { Actor } from '@/lib/authz/can';

/**
 * P2 §6 audit writer. Call it with the transaction client of the change it describes, so a change
 * without its audit record cannot be committed. Each event is also written to stdout (CloudWatch).
 * `details` must never contain secrets: callers pass before/after values of non-secret fields only,
 * and secrets as the literal "changed".
 */
export interface RequestInfo {
  ip: string | null;
  userAgent: string | null;
  requestId: string;
}

export interface AuditInput {
  actor: Actor | { label: string; userId?: string | null };
  action: string;
  buId?: string | null;
  severity?: 'INFO' | 'HIGH';
  target?: { type: string; id?: string | null; label?: string | null };
  details?: Prisma.InputJsonValue;
  request?: RequestInfo | null;
}

type Db = Pick<Prisma.TransactionClient, 'auditEvent'>;

/** Who did it and from where: passed by route handlers to every audited repository command. */
export interface AuditCtx {
  actor: AuditInput['actor'];
  request: RequestInfo | null;
}

/** The system actor, for scheduled work (P2 §6 `actorType: SYSTEM`). */
export const SYSTEM_AUDIT: AuditCtx = { actor: { label: 'system', userId: null }, request: null };

/** Audit context for a route handler's request. */
export function auditCtx(actor: AuditInput['actor'], req: Request | Headers | null): AuditCtx {
  return { actor, request: req ? requestInfo(req instanceof Request ? req.headers : req) : null };
}

/**
 * Field-level diff for `details` (P2 §6 "before/after"): only fields that changed. Keys listed in
 * `secretKeys` are never shown, only reported as "changed".
 */
export function diff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  secretKeys: readonly string[] = [],
): Record<string, { before: unknown; after: unknown } | 'changed'> {
  const out: Record<string, { before: unknown; after: unknown } | 'changed'> = {};
  for (const k of Object.keys(after)) {
    if (after[k] === undefined) continue;
    const a = before[k] ?? null;
    const b = after[k] ?? null;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    out[k] = secretKeys.includes(k) ? 'changed' : { before: a, after: b };
  }
  return out;
}

export function requestInfo(headers: Headers | null | undefined): RequestInfo {
  const forwarded = headers?.get('x-forwarded-for')?.split(',')[0]?.trim();
  const rid = headers?.get('x-request-id') ?? headers?.get('x-amzn-trace-id');
  return {
    ip: forwarded || headers?.get('x-real-ip') || null,
    userAgent: headers?.get('user-agent')?.slice(0, 512) ?? null,
    requestId: rid?.slice(0, 128) || randomUUID(),
  };
}

export function actorFields(actor: AuditInput['actor']): { actorType: 'USER' | 'SYSTEM'; actorUserId: string | null; actorLabel: string } {
  if ('label' in actor) {
    return { actorType: actor.userId ? 'USER' : 'SYSTEM', actorUserId: actor.userId ?? null, actorLabel: actor.label };
  }
  if (!actor.user) return { actorType: 'SYSTEM', actorUserId: null, actorLabel: 'system' };
  return { actorType: 'USER', actorUserId: actor.user.id, actorLabel: `${actor.user.name} <${actor.user.email}>` };
}

export async function audit(db: Db, e: AuditInput): Promise<void> {
  const a = actorFields(e.actor);
  const row = await db.auditEvent.create({
    data: {
      ...a,
      action: e.action,
      buId: e.buId ?? null,
      severity: e.severity ?? 'INFO',
      targetType: e.target?.type ?? null,
      targetId: e.target?.id ?? null,
      targetLabel: e.target?.label ?? null,
      details: e.details ?? undefined,
      ip: e.request?.ip ?? null,
      userAgent: e.request?.userAgent ?? null,
      requestId: e.request?.requestId ?? null,
    },
    select: { id: true, occurredAt: true },
  });
  logger.info(
    {
      audit: {
        id: row.id,
        occurredAt: row.occurredAt.toISOString(),
        ...a,
        action: e.action,
        buId: e.buId ?? null,
        severity: e.severity ?? 'INFO',
        target: e.target ?? null,
        details: e.details ?? null,
        ip: e.request?.ip ?? null,
        requestId: e.request?.requestId ?? null,
      },
    },
    'audit',
  );
}

/** Audit outside a caller's transaction (sign-in events, system jobs). */
export function auditNow(e: AuditInput): Promise<void> {
  return audit(prisma, e);
}
