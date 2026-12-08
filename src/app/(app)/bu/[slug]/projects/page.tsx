import { CalendarClock, FolderPlus, Plus } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { cn } from 'cn';
import { ProjectsTable, type ProjectRow } from '@/components/projects/ProjectsTable';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { EmptyState } from '@/components/states/EmptyState';
import { TableSkeleton } from '@/components/states/Skeletons';
import { StatusIcon } from '@/components/status';
import { buttonVariants } from '@/components/ui/button';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { formatDateTime, formatRelative } from '@/lib/format';
import { HELP_LINKS } from '@/lib/help-links';
import { buDisplayName } from '@/lib/repos/bus';
import { listProjects, projectsHomeStats } from '@/lib/repos/projects';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.projects.title };

/** Projects home per BU (DESIGN_SPEC §6.1, P2 §8.2): Readers see only their assigned projects. */
export default async function ProjectsPage({ params }: PageProps<'/bu/[slug]/projects'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'bu:read', await buScopeBySlug(slug)));
  const readerOnly = !actor.isSystemAdmin && actor.memberships.get(scope.buId) === 'READER';
  const projects = await listProjects({
    buId: scope.buId,
    projectIds: readerOnly ? (actor.readerProjectIds.get(scope.buId) ?? new Set<string>()) : null,
  });
  const canCreate = can(actor, 'project:create', scope);
  const canToggle = can(actor, 'project:update', scope);
  const base = `/bu/${slug}/projects`;
  const buName = (await buDisplayName(scope.buId)) || slug;

  return (
    <section className="space-y-6">
      <Breadcrumbs items={[{ label: buName, href: base }, { label: t.projects.title }]} />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{t.projects.title}</h1>
          <p className="text-sm text-muted-foreground">{t.projects.subtitle(buName)}</p>
        </div>
        {projects.length > 0 && canCreate ? (
          <Link href={`${base}/new`} className={buttonVariants()}>
            <Plus aria-hidden />
            {t.projects.newProject}
          </Link>
        ) : null}
      </div>

      {projects.length === 0 ? (
        <EmptyState
          Icon={FolderPlus}
          title={canCreate ? t.projects.emptyTitle : t.projects.emptyReaderTitle}
          action={
            canCreate ? (
              <Link href={`${base}/new`} className={buttonVariants({ size: 'lg' })}>
                <Plus aria-hidden />
                {t.projects.newProject}
              </Link>
            ) : null
          }
          secondary={
            canCreate ? (
              <a href={HELP_LINKS.checksFormat} target="_blank" rel="noreferrer" className="text-sm font-medium text-brand hover:underline">
                {t.projects.formatGuide}
              </a>
            ) : null
          }
        >
          {canCreate ? t.projects.emptyBody : t.projects.emptyReaderBody}
        </EmptyState>
      ) : (
        <Suspense fallback={<TableSkeleton rows={Math.min(projects.length, 8)} columns={6} />}>
          <ProjectsOverview projects={projects} base={base} canToggle={canToggle} />
        </Suspense>
      )}
    </section>
  );
}

async function ProjectsOverview({ projects, base, canToggle }: { projects: Awaited<ReturnType<typeof listProjects>>; base: string; canToggle: boolean }) {
  const now = new Date();
  const stats = await projectsHomeStats(
    projects.map((p) => p.id),
    now,
  );
  const rows: ProjectRow[] = projects.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    href: `${base}/${p.id}`,
    source: p.source ? { engine: p.source.engine, label: p.source.label } : null,
    target: p.target ? { engine: p.target.engine, label: p.target.label } : null,
    lastRun: p.lastRun
      ? { status: p.lastRun.status, href: `${base}/${p.id}/runs/${p.lastRun.id}`, relative: formatRelative(p.lastRun.startedAt, now), absolute: formatDateTime(p.lastRun.startedAt, p.timezone), startedAt: p.lastRun.startedAt }
      : null,
    openDefects: stats.openDefects.get(p.id) ?? 0,
    recent: stats.recent.get(p.id) ?? [],
    scheduleSummary: p.scheduleSummary,
    schedule: !p.enabled ? 'PAUSED' : p.nextRun ? 'SCHEDULED' : 'MANUAL',
    enabled: p.enabled,
    nextRun: p.nextRun ? { relative: formatRelative(p.nextRun, now), absolute: formatDateTime(p.nextRun, p.timezone) } : null,
  }));
  const failing = rows.filter((r) => r.lastRun?.status === 'FAILED').length;
  const errored = rows.filter((r) => r.lastRun?.status === 'ERROR').length;
  const next = projects
    .filter((p) => p.enabled && p.nextRun)
    .sort((a, b) => String(a.nextRun).localeCompare(String(b.nextRun)))[0];
  const s = t.projects.summary;
  return (
    <>
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <SummaryCard href={base} label={s.projects} value={rows.length} />
        <SummaryCard href={`${base}?status=FAILED`} label={s.failing} value={failing} status={failing ? 'FAILED' : undefined} />
        <SummaryCard href={`${base}?status=ERROR`} label={s.couldntRun} value={errored} status={errored ? 'ERROR' : undefined} />
        <SummaryCard label={s.runs24h} value={stats.runsLast24h} />
        <li className="col-span-2 rounded-md border bg-surface p-4 lg:col-span-1">
          <p className="text-xs font-medium text-muted-foreground">{s.nextRun}</p>
          {next?.nextRun ? (
            <p className="mt-1 flex items-center gap-2" title={formatDateTime(next.nextRun, next.timezone)}>
              <CalendarClock className="size-5 shrink-0 text-brand" aria-hidden />
              <span className="min-w-0">
                <span className="block truncate font-semibold">{formatRelative(next.nextRun, now)}</span>
                <span className="block truncate text-xs text-muted-foreground">{next.name}</span>
              </span>
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">{s.none}</p>
          )}
        </li>
      </ul>
      <ProjectsTable rows={rows} canToggle={canToggle} />
    </>
  );
}

function SummaryCard({ label, value, href, status }: { label: string; value: number; href?: string; status?: string }) {
  const body = (
    <>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 flex items-center gap-2 text-2xl font-semibold tabular-nums">
        {status ? <StatusIcon status={status} size={20} /> : null}
        {value.toLocaleString('en-US')}
      </p>
    </>
  );
  return (
    <li>
      {href ? (
        <Link href={href} className={cn('block h-full rounded-md border bg-surface p-4 transition-colors hover:border-brand hover:bg-brand-tint/40')}>
          {body}
        </Link>
      ) : (
        <div className="h-full rounded-md border bg-surface p-4">{body}</div>
      )}
    </li>
  );
}
