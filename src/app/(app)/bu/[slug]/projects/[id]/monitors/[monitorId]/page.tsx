import { Clock, Pencil } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/AutoRefresh';
import { DeleteMonitorButton, MonitorEnabledToggle, RunNowButton } from '@/components/monitors/MonitorActions';
import { freshnessState, monitorToInput, triggerText } from '@/components/monitors/monitor-text';
import { TierCounts } from '@/components/monitors/TierCounts';
import { ProjectTabs } from '@/components/projects/ProjectTabs';
import { formatWindow } from '@/components/report/windowText';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { StatusBadge } from '@/components/status';
import { buttonVariants } from '@/components/ui/button';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { formatDateTime, formatRelative } from '@/lib/format';
import { monitorChecks, monitorProjectFacts, monitorRunsWithTiers, monitorView } from '@/lib/repos/monitors';
import { authorize, monitorScope } from '@/lib/repos/scope';
import { pageParam } from '@/lib/validation/project';
import { MonitorChecks, MonitorLineage, MonitorRuns, MonitorSettings } from './MonitorParts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Monitor' };

const M = t.monitors;

/** Monitor detail (SPEC_MONITORS_AND_RULES §12.4): `monitor:read`; the monitor must belong to the project in the URL. */
export default async function MonitorPage({ params, searchParams }: PageProps<'/bu/[slug]/projects/[id]/monitors/[monitorId]'>) {
  const { slug, id, monitorId } = await params;
  const sp = await searchParams;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'monitor:read', await monitorScope(monitorId)));
  if (scope.buSlug !== slug || scope.projectId !== id) notFound();
  const page = pageParam(typeof sp.page === 'string' ? sp.page : null);
  const [m, project, runs, checks] = await Promise.all([monitorView(scope.monitorId), monitorProjectFacts(scope.projectId), monitorRunsWithTiers(scope.monitorId, page), monitorChecks(scope.monitorId)]);
  if (!m) notFound();

  const projectPath = `/bu/${slug}/projects/${scope.projectId}`;
  const monitorPath = `${projectPath}/monitors/${m.id}`;
  const canManage = can(actor, 'monitor:update', scope);
  const canDelete = can(actor, 'monitor:delete', scope);
  const canRun = can(actor, 'monitor:run', scope);
  const now = new Date();
  const last = m.lastRun;
  const fresh = freshnessState(Boolean(m.freshnessConfig), last);
  const trigger = triggerText({ ...m, upstream: m.upstream.map((u) => ({ name: u.upstream.name, condition: u.condition })) });

  return (
    <section className="space-y-6">
      <AutoRefresh active={last?.status === 'RUNNING'} />
      <Breadcrumbs
        items={[
          { label: project.bu.name, href: `/bu/${slug}/projects` },
          { label: project.name, href: projectPath },
          { label: M.title, href: projectPath },
          { label: m.name },
        ]}
      />
      <header className="flex flex-col gap-4 rounded-md border bg-surface p-5 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold">{m.name}</h1>
            <StatusBadge status={last?.status ?? 'NONE'} />
            {m.lastTiers ? <TierCounts counts={m.lastTiers} /> : null}
          </div>
          {m.description ? <p className="text-sm text-muted-foreground">{m.description}</p> : null}
          <p className="text-sm">{trigger}</p>
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
            <div className="flex gap-1">
              <dt>{M.lastRun}:</dt>
              <dd>
                {last ? (
                  <Link href={`${projectPath}/runs/${last.id}`} className="text-brand hover:underline" title={formatDateTime(last.startedAt, m.timezone)}>
                    {formatRelative(last.startedAt, now)}
                  </Link>
                ) : (
                  M.noRuns
                )}
              </dd>
            </div>
            {last?.windowStart && last.windowEnd ? (
              <div className="flex gap-1">
                <dt>{M.col.window}:</dt>
                <dd>{formatWindow({ start: last.windowStart.toISOString(), end: last.windowEnd.toISOString() }, m.timezone)}</dd>
              </div>
            ) : null}
            <div className="flex gap-1">
              <dt>{M.nextRun}:</dt>
              <dd title={m.nextRun ? formatDateTime(m.nextRun, m.timezone) : undefined}>{!m.enabled ? M.paused : m.nextRun ? `${formatDateTime(m.nextRun, m.timezone)} · ${formatRelative(m.nextRun, now)}` : M.noNextRun}</dd>
            </div>
            {fresh ? (
              <div className="flex items-center gap-1">
                <dt className="sr-only">{M.settings.freshness}</dt>
                <dd className="flex items-center gap-1">
                  <Clock className="size-3.5" aria-hidden />
                  {M.freshness[fresh]}
                  {last?.status === 'RUNNING' && last.statusReason ? ` · ${last.statusReason}` : ''}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {canManage ? <MonitorEnabledToggle monitorId={m.id} name={m.name} input={monitorToInput(m)} showText /> : null}
          {canManage ? (
            <Link href={`${monitorPath}/edit`} className={buttonVariants({ variant: 'outline' })}>
              <Pencil aria-hidden />
              {M.settings.edit}
            </Link>
          ) : null}
          {canRun ? <RunNowButton monitorId={m.id} name={m.name} timezone={m.timezone} checks={checks.filter((c) => c.selected).map((c) => c.name)} runPath={`${projectPath}/runs`} size="default" variant="default" /> : null}
        </div>
      </header>

      <ProjectTabs
        initial={typeof sp.tab === 'string' ? sp.tab : undefined}
        tabs={[
          {
            value: 'runs',
            label: M.tabs.runs,
            count: runs.total,
            content: (
              <>
                <h2 className="sr-only">{M.tabs.runs}</h2>
                <MonitorRuns data={runs} runPath={`${projectPath}/runs`} pageHref={(p) => `${monitorPath}?page=${p}`} timezone={m.timezone} />
              </>
            ),
          },
          {
            value: 'checks',
            label: M.tabs.checks,
            count: checks.filter((c) => c.selected).length,
            content: (
              <>
                <h2 className="sr-only">{M.tabs.checks}</h2>
                <MonitorChecks checks={checks} />
              </>
            ),
          },
          {
            value: 'settings',
            label: M.tabs.settings,
            content: (
              <>
                <h2 className="sr-only">{M.tabs.settings}</h2>
                <MonitorSettings
                  m={m}
                  projectPath={projectPath}
                  showSql={can(actor, 'querySet:read', scope)}
                  actions={
                    canManage || canDelete ? (
                      <>
                        {canManage ? (
                          <Link href={`${monitorPath}/edit`} className={buttonVariants({ variant: 'outline' })}>
                            <Pencil aria-hidden />
                            {M.settings.edit}
                          </Link>
                        ) : null}
                        {canDelete ? <DeleteMonitorButton monitorId={m.id} name={m.name} redirectTo={projectPath} /> : null}
                      </>
                    ) : null
                  }
                />
              </>
            ),
          },
          {
            value: 'lineage',
            label: M.tabs.lineage,
            content: (
              <>
                <h2 className="sr-only">{M.tabs.lineage}</h2>
                <MonitorLineage m={m} monitorsPath={`${projectPath}/monitors`} />
              </>
            ),
          },
        ]}
      />
    </section>
  );
}
