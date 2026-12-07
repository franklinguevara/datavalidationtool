import 'server-only';

/** Process-wide flag set by the job worker bootstrap; read by /api/health. */
const g = globalThis as unknown as { __dvtWorkerRunning?: boolean };

export function setWorkerRunning(running: boolean): void {
  g.__dvtWorkerRunning = running;
}

export function isWorkerRunning(): boolean {
  return g.__dvtWorkerRunning === true;
}
