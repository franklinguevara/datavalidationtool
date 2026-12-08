import { NextResponse } from 'next/server';
import { pingDatabase } from '@/lib/repos/health';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { isWorkerRunning } from '@/lib/worker-state';

export const dynamic = 'force-dynamic';

export async function GET() {
  const worker = env().DVT_WORKER_ENABLED ? (isWorkerRunning() ? 'running' : 'starting') : 'disabled';
  try {
    await pingDatabase();
    return NextResponse.json({ status: 'ok', db: 'ok', worker });
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'health check: app DB unreachable');
    return NextResponse.json({ status: 'error', db: 'error', worker }, { status: 503 });
  }
}
