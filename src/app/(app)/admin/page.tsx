import { guard, pageActor } from '@/lib/auth/page-guard';
import { requirePermission } from '@/lib/authz/errors';
import { checkDirectory, directoryConfigured } from '@/lib/directory/graph';
import { env } from '@/lib/env';
import { formatDateTime } from '@/lib/format';
import { lastEntraSync } from '@/lib/jobs/entra-sync';
import { isWorkerRunning } from '@/lib/worker-state';

export const dynamic = 'force-dynamic';

/** Admin → Settings / status (P2 §8.3): Entra configuration check, last directory sync, worker. */
export default async function AdminStatusPage() {
  const { actor } = await pageActor();
  await guard(() => requirePermission(actor, 'user:manageGlobal', {}));
  const e = env();
  const [graph, sync] = await Promise.all([checkDirectory(), lastEntraSync()]);
  const worker = e.DVT_WORKER_ENABLED ? (isWorkerRunning() ? 'Running' : 'Starting') : 'Disabled';
  const row = (label: string, value: React.ReactNode) => (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </>
  );
  return (
    <section className="max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">Settings and status</h1>
      <dl className="grid grid-cols-[14rem_1fr] gap-x-4 gap-y-2 rounded-lg border p-4 text-sm">
        {row('Entra tenant ID', e.ENTRA_TENANT_ID ?? 'Not configured')}
        {row('Entra app (client) ID', e.ENTRA_CLIENT_ID ?? 'Not configured')}
        {row('Microsoft Graph', directoryConfigured() ? (graph.ok ? `OK — ${graph.message}` : `Error — ${graph.message}`) : 'Not configured')}
        {row(
          'Last directory sync',
          sync ? `${sync.ok ? 'Succeeded' : 'Failed'} ${formatDateTime(sync.at, e.DVT_DEFAULT_TIMEZONE)} — ${JSON.stringify(sync.details)}` : 'Never',
        )}
        {row('Directory sync schedule', `${e.DVT_ENTRA_SYNC_CRON} (UTC)`)}
        {row('Break-glass sign-in', e.DVT_BREAKGLASS_ENABLED ? 'Enabled' : 'Disabled')}
        {row('Job worker', worker)}
        {row('Session limits', `${e.DVT_SESSION_IDLE_MINUTES} min idle, ${e.DVT_SESSION_MAX_HOURS} h maximum`)}
        {row('Audit retention', `${e.DVT_AUDIT_RETENTION_DAYS} days`)}
      </dl>
    </section>
  );
}
