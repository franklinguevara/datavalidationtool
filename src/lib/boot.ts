import 'server-only';
import { env } from './env';
import { logger } from './logger';

/** Server boot: fail fast on bad env. The job worker is wired in Phase 3. */
export async function bootServer(): Promise<void> {
  const e = env();
  logger.info({ workerEnabled: e.DVT_WORKER_ENABLED }, 'DVT server booting');
}
