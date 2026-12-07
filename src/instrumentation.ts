/**
 * Next.js instrumentation hook (SPEC §4.2): validates env at boot and starts the
 * pg-boss worker in the Node.js runtime unless DVT_WORKER_ENABLED=false.
 *
 * A configuration error (missing/invalid env, SPEC §9.1 auth guard) stops the process with exit
 * code 1: Next.js would otherwise keep running and answer every request with 500.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { bootServerOrExit } = await import('./lib/boot');
  await bootServerOrExit();
}
