import { CheckCircle2, CircleDashed, XCircle } from 'lucide-react';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PageHeader } from '@/components/shell/PageHeader';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { requirePermission } from '@/lib/authz/errors';
import { checkDirectory, directoryConfigured } from '@/lib/directory/graph';
import { env } from '@/lib/env';
import { formatDateTime } from '@/lib/format';
import { lastEntraSync } from '@/lib/jobs/entra-sync';
import { isWorkerRunning } from '@/lib/worker-state';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.admin.status };

const A = t.admin;
type Health = 'ok' | 'error' | 'off';

/** Admin → Settings and status (P2 §8.3): Entra configuration check, last directory sync, worker. */
export default async function AdminStatusPage() {
  const { actor } = await pageActor();
  await guard(() => requirePermission(actor, 'user:manageGlobal', {}));
  const e = env();
  const [graph, sync] = await Promise.all([checkDirectory(), lastEntraSync()]);
  const workerHealth: Health = e.DVT_WORKER_ENABLED ? (isWorkerRunning() ? 'ok' : 'off') : 'off';
  const worker = e.DVT_WORKER_ENABLED ? (isWorkerRunning() ? A.running : A.starting) : A.disabled;
  return (
    <section className="max-w-4xl space-y-6">
      <PageHeader crumbs={[{ label: A.title, href: '/admin' }, { label: A.status }]} title={A.status} subtitle={A.statusSubtitle} />
      <Group title={A.sections.identity}>
        <Row label={A.rows.tenant} health={e.ENTRA_TENANT_ID ? 'ok' : 'off'}>
          <span className="font-mono text-xs">{e.ENTRA_TENANT_ID ?? A.notConfigured}</span>
        </Row>
        <Row label={A.rows.client} health={e.ENTRA_CLIENT_ID ? 'ok' : 'off'}>
          <span className="font-mono text-xs">{e.ENTRA_CLIENT_ID ?? A.notConfigured}</span>
        </Row>
        <Row label={A.rows.graph} health={directoryConfigured() ? (graph.ok ? 'ok' : 'error') : 'off'}>
          {directoryConfigured() ? `${graph.ok ? A.ok : A.error}: ${graph.message}` : A.notConfigured}
        </Row>
        <Row label={A.rows.lastSync} health={sync ? (sync.ok ? 'ok' : 'error') : 'off'}>
          {sync ? (
            <>
              {sync.ok ? A.succeeded : A.failed} · {formatDateTime(sync.at, e.DVT_DEFAULT_TIMEZONE)}
              <details className="mt-1">
                <summary className="cursor-pointer text-xs font-medium text-brand">{t.audit.showDetails}</summary>
                <pre className="mt-1 overflow-x-auto rounded-sm bg-surface-sunken p-2 font-mono text-xs whitespace-pre-wrap">{JSON.stringify(sync.details, null, 2)}</pre>
              </details>
            </>
          ) : (
            A.never
          )}
        </Row>
        <Row label={A.rows.breakGlass} health={e.DVT_BREAKGLASS_ENABLED ? 'ok' : 'off'}>
          {e.DVT_BREAKGLASS_ENABLED ? A.enabled : A.disabled}
        </Row>
      </Group>
      <Group title={A.sections.jobs}>
        <Row label={A.rows.worker} health={workerHealth}>
          {worker}
        </Row>
        <Row label={A.rows.syncSchedule}>
          <span className="font-mono text-xs">{e.DVT_ENTRA_SYNC_CRON}</span> (UTC)
        </Row>
      </Group>
      <Group title={A.sections.policies}>
        <Row label={A.rows.sessions}>{A.sessionLimits(e.DVT_SESSION_IDLE_MINUTES, e.DVT_SESSION_MAX_HOURS)}</Row>
        <Row label={A.rows.retention}>{A.days(e.DVT_AUDIT_RETENTION_DAYS)}</Row>
      </Group>
    </section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-md border bg-surface">
      <h2 className="border-b px-5 py-3 font-semibold">{title}</h2>
      <dl className="divide-y">{children}</dl>
    </section>
  );
}

function Row({ label, health, children }: { label: string; health?: Health; children: ReactNode }) {
  const Icon = health === 'ok' ? CheckCircle2 : health === 'error' ? XCircle : CircleDashed;
  return (
    <div className="grid gap-1 px-5 py-3 text-sm sm:grid-cols-[16rem_1fr]">
      <dt className="flex items-center gap-2 text-muted-foreground">
        {health ? <Icon className={`size-4 ${health === 'ok' ? 'text-status-pass' : health === 'error' ? 'text-status-fail' : 'text-status-skipped'}`} aria-label={health === 'ok' ? A.ok : health === 'error' ? A.error : A.notConfigured} /> : <span className="size-4" aria-hidden />}
        {label}
      </dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
