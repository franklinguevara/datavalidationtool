import { NextResponse } from 'next/server';
import { apiError, readJson, validationError } from '@/lib/api';
import { toConnectionConfig } from '@/lib/connections';
import { testConnection } from '@/lib/connectors';
import { oracleEnabled } from '@/lib/connectors/oracle';
import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { testConnectionRequestSchema } from '@/lib/validation/connection';

export const dynamic = 'force-dynamic';

/**
 * SPEC §6.4: test an unsaved or saved connection. For a saved one (projectId + role), blank secret
 * fields use the stored values. The response never contains secrets.
 */
export async function POST(req: Request) {
  const json = await readJson(req);
  if (!json.ok) return json.response;
  const parsed = testConnectionRequestSchema.safeParse(json.body);
  if (!parsed.success) return validationError(parsed.error);
  const { projectId, role, connection } = parsed.data;

  if (connection.engine === 'ORACLE' && !oracleEnabled()) {
    return apiError(
      400,
      'ENGINE_DISABLED',
      'The Oracle connector is not enabled (set DVT_ENABLE_ORACLE=true)',
    );
  }
  if ((projectId && !role) || (!projectId && role)) {
    return apiError(400, 'VALIDATION_ERROR', 'projectId and role must be given together');
  }

  let stored = null;
  if (projectId && role) {
    stored = await prisma.connection.findUnique({ where: { projectId_role: { projectId, role } } });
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

  const result = await testConnection(config);
  logger.info(
    {
      engine: config.engine,
      connectionType: config.connectionType,
      ok: result.ok,
      latencyMs: result.ok ? result.latencyMs : undefined,
    },
    'connection test',
  );
  return NextResponse.json(result);
}
