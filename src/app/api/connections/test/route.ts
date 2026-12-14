import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { toConnectionConfig } from '@/lib/connections';
import { testConnection } from '@/lib/connectors';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx, auditNow } from '@/lib/repos/audit';
import { storedConnectionById } from '@/lib/repos/connections';
import { storedConnection } from '@/lib/repos/projects';
import { authorize, buScopeById, connectionScope, projectScope } from '@/lib/repos/scope';
import { logger } from '@/lib/logger';
import { SlotTimeoutError, withSlot } from '@/lib/runs/connection-slots';
import { testConnectionRequestSchema } from '@/lib/validation/connection';

export const dynamic = 'force-dynamic';

/**
 * SPEC §6.4: test an unsaved or saved connection. For a saved one (`connectionId`, or projectId + role for
 * the project form), blank secret fields use the stored values. The response never contains secrets.
 */
export async function POST(req: Request) {
  return handle(() => testRoute(req));
}

async function testRoute(req: Request): Promise<Response> {
  const { actor } = await requireActor(req);
  const json = await readJson(req);
  if (!json.ok) return json.response;
  const parsed = testConnectionRequestSchema.safeParse(json.body);
  if (!parsed.success) return validationError(parsed.error);
  const { projectId, role, connection, buId, connectionId } = parsed.data;

  if ((projectId && !role) || (!projectId && role)) {
    return apiError(400, 'VALIDATION_ERROR', 'projectId and role must be given together');
  }
  // P2 §4: a saved connection takes its BU from the project; an unsaved one (new project form)
  // names the BU it is tested for, which must be one where the actor may test connections.
  let scope: { buId: string; projectId?: string; projectName?: string; connectionName?: string | null };
  if (connectionId) {
    scope = authorize(actor, 'connection:test', await connectionScope(connectionId));
  } else if (projectId) {
    scope = authorize(actor, 'connection:test', await projectScope(projectId));
  } else {
    if (!buId) return apiError(400, 'VALIDATION_ERROR', 'buId is required to test an unsaved connection');
    scope = authorize(actor, 'connection:test', await buScopeById(buId));
  }

  let stored = null;
  if (connectionId) {
    stored = await storedConnectionById(connectionId);
    if (!stored) return apiError(404, 'NOT_FOUND', 'Saved connection not found');
  } else if (projectId && role) {
    stored = await storedConnection(projectId, role);
    if (!stored) return apiError(404, 'NOT_FOUND', 'Saved connection not found');
  }

  let config;
  try {
    config = toConnectionConfig(connection, stored);
  } catch {
    return apiError(
      500,
      'SECRET_UNREADABLE',
      'A stored secret could not be decrypted; re-enter it and try again',
    );
  }

  // A saved connection's test holds one of its slots, waiting at most 10 s (SPEC_MONITORS_AND_RULES §3).
  // An unsaved connection has no slots yet.
  let result: Awaited<ReturnType<typeof testConnection>>;
  try {
    result = stored
      ? await withSlot(stored.id, { label: `${scope.projectName} (Test connection)`, checkName: 'Test connection' }, () => testConnection(config), { waitMs: 10_000 })
      : await testConnection(config);
  } catch (e) {
    if (!(e instanceof SlotTimeoutError)) throw e;
    result = { ok: false, error: e.message };
  }
  logger.info(
    {
      engine: config.engine,
      connectionType: config.connectionType,
      ok: result.ok,
      latencyMs: result.ok ? result.latencyMs : undefined,
    },
    'connection test',
  );
  // P2 §6 connection.tested: engine, host and outcome only (the error text may echo user input).
  await auditNow({
    ...auditCtx(actor, req),
    action: 'connection.tested',
    buId: scope.buId,
    target: scope.projectId
      ? { type: 'connection', id: stored?.id ?? null, label: `${scope.projectName} / ${connectionId ? (scope.connectionName ?? 'connection') : role === 'SOURCE' ? 'source' : 'target'}` }
      : { type: 'connection', label: 'unsaved connection' },
    details: { engine: config.engine, host: 'host' in config ? (config.host ?? null) : null, ok: result.ok },
  });
  return NextResponse.json(result);
}
