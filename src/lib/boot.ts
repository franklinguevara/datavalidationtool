import 'server-only';
import { env } from './env';
import { logger } from './logger';

const RETRY_MS = 30_000;
const g = globalThis as unknown as { __dvtBooted?: boolean };

/**
 * Server boot (SPEC §4.2): fail fast on bad env, then start the pg-boss worker unless
 * DVT_WORKER_ENABLED=false. A worker start failure (e.g. app DB not reachable yet) is retried,
 * not fatal, so the web UI and /api/health still come up.
 */
export async function bootServer(): Promise<void> {
  const e = env();
  if (g.__dvtBooted) return;
  g.__dvtBooted = true;
  logger.info({ workerEnabled: e.DVT_WORKER_ENABLED }, 'DVT server booting');
  await bootstrapWithRetry();
  if (!e.DVT_WORKER_ENABLED) return;

  const { startWorker, stopWorker } = await import('./jobs/worker');
  const tryStart = async (): Promise<void> => {
    try {
      await startWorker();
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err), retryInMs: RETRY_MS },
        'job worker failed to start',
      );
      setTimeout(() => void tryStart(), RETRY_MS).unref();
    }
  };
  void tryStart();

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'stopping job worker');
    void stopWorker().finally(() => process.exit(0));
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

/**
 * P2 §1.5: break-glass account and Entra System Admin bootstrap. A configuration error (first boot
 * in production without the initial password) is fatal; a database that is not reachable yet is
 * retried in the background like the worker.
 */
async function bootstrapWithRetry(): Promise<void> {
  const { bootstrapAccounts } = await import('./auth/bootstrap');
  try {
    await bootstrapAccounts();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('DVT_BREAKGLASS_INITIAL_PASSWORD')) throw err;
    logger.error({ err: message, retryInMs: RETRY_MS }, 'account bootstrap failed');
    setTimeout(() => void bootstrapWithRetry().catch(() => undefined), RETRY_MS).unref();
  }
}

/** Instrumentation entry: a configuration error ends the process (exit 1) instead of serving 500s. */
export async function bootServerOrExit(): Promise<void> {
  try {
    await bootServer();
  } catch (err) {
    // parseEnv messages list problems only, never values.
    console.error(`DVT cannot start: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
