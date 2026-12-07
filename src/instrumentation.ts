/**
 * Next.js instrumentation hook (SPEC §4.2): validates env at boot and starts the
 * pg-boss worker in the Node.js runtime unless DVT_WORKER_ENABLED=false.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { bootServer } = await import('./lib/boot');
  await bootServer();
}
