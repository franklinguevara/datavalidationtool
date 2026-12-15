import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PrintButton } from '@/components/PrintButton';
import { StackedBars } from '@/components/StackedBars';
import { CheckCircle2, Minus } from 'lucide-react';
import type { Metadata } from 'next';
import { ViewExportMenu } from '@/components/report/ViewExportMenu';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { StatusBadge, statusMeta } from '@/components/status';
import { t } from '@/i18n/en';
import { buDisplayName } from '@/lib/repos/bus';
import { ViewEditorButton } from '@/components/ViewEditor';
import { buttonVariants } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { DEFECT_TYPES } from '@/lib/compare/types';
import { defectTypeLabel } from '@/components/DefectTable';
import { env } from '@/lib/env';
import { formatCount, formatDateTime } from '@/lib/format';
import { listProjects } from '@/lib/repos/projects';
import { authorize, viewScope } from '@/lib/repos/scope';
import { viewForActor } from '@/lib/repos/views';
import { ServiceError } from '@/lib/projects/errors';
import { DeleteViewButton } from './ViewActions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Saved view' };
const V = t.views;
const C2 = t.views.col2;

const STATUS_SERIES = [
  { key: 'PASSED', label: statusMeta('PASSED').label, className: 'bg-status-pass' },
  { key: 'PASSED_WITH_EXCEPTIONS', label: statusMeta('PASSED_WITH_EXCEPTIONS').label, className: 'bg-status-accepted' },
  { key: 'NEEDS_REVIEW', label: statusMeta('NEEDS_REVIEW').label, className: 'bg-tier-review' },
  { key: 'FAILED', label: statusMeta('FAILED').label, className: 'bg-status-fail' },
  { key: 'ERROR', label: statusMeta('ERROR').label, className: 'bg-status-error' },
  { key: 'NOT_READY', label: statusMeta('NOT_READY').label, className: 'bg-status-error/60' },
  { key: 'SKIPPED', label: statusMeta('SKIPPED').label, className: 'bg-status-skipped' },
  { key: 'RUNNING', label: statusMeta('RUNNING').label, className: 'bg-status-running' },
];
const TYPE_COLORS = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5', 'bg-status-skipped', 'bg-status-accepted', 'bg-status-error'];
const TYPE_SERIES = DEFECT_TYPES.map((t, i) => ({ key: t, label: defectTypeLabel(t), className: TYPE_COLORS[i % TYPE_COLORS.length] }));

/** A saved view (P2 §5.4): live widgets; Readers see only their assigned projects. `?print=1` = print view. */
export default async function ViewPage({ params, searchParams }: PageProps<'/bu/[slug]/views/[id]'>) {
  const { slug, id } = await params;
  const print = (await searchParams).print === '1';
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'view:read', await viewScope(id, actor.user?.id ?? null)));
  if (scope.buSlug !== slug) notFound();
  const tz = env().DVT_DEFAULT_TIMEZONE;
  let result;
  try {
    result = await viewForActor(actor, scope);
  } catch (e) {
    if (e instanceof ServiceError && e.code === 'INVALID_DEFINITION') {
      return (
        <p role="alert" className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-4 text-sm">
          {e.message}
        </p>
      );
    }
    throw e;
  }
  const { view, data, projects } = result;
  const def = view.definition!;
  const canEdit = can(actor, 'view:update', scope);
  const base = `/bu/${slug}/views/${view.id}`;
  const editorProjects = canEdit && !print ? (await listProjects({ buId: scope.buId, projectIds: null })).map((p) => ({ id: p.id, name: p.name })) : [];
  const runHref = (projectId: string, runId: string) => `/bu/${slug}/projects/${projectId}/runs/${runId}`;
  const buName = (await buDisplayName(scope.buId)) || slug;

  return (
    <section className="space-y-6">
      <div className="print:hidden">
        <Breadcrumbs items={[{ label: buName, href: `/bu/${slug}/projects` }, { label: V.title, href: `/bu/${slug}/views` }, { label: view.name }]} />
      </div>
      <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{view.name}</h1>
        {view.description ? <p className="max-w-prose text-sm text-muted-foreground">{view.description}</p> : null}
        <p className="text-sm text-muted-foreground tabular-nums">{V.range(formatDateTime(data.range.from, tz), formatDateTime(data.range.to, tz), V.runsCount(data.runsTotal))}</p>
        {projects.shown < projects.total ? (
          <p role="status" className="text-sm">
            {V.partial(projects.shown, projects.total)}
          </p>
        ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 print:hidden">
          {print ? (
            <>
              <PrintButton />
              <Link href={base} className={buttonVariants({ variant: 'outline' })}>
                {V.backToView}
              </Link>
            </>
          ) : (
            <>
              {canEdit ? (
                <ViewEditorButton
                  label={V.editView}
                  variant="outline"
                  buId={scope.buId}
                  buSlug={slug}
                  projects={editorProjects}
                  view={{ id: view.id, name: view.name, description: view.description, visibility: view.visibility, definition: def }}
                />
              ) : null}
              <ViewExportMenu viewId={view.id} printHref={`${base}?print=1`} />
              {can(actor, 'view:delete', scope) ? <DeleteViewButton viewId={view.id} name={view.name} afterDelete={`/bu/${slug}/views`} /> : null}
            </>
          )}
        </div>
      </header>

      {def.layout.latestStatus ? (
        <section className="space-y-3 rounded-md border bg-surface p-5 break-inside-avoid-page">
          <h2 className="text-lg font-semibold">{V.widgets.latestStatus}</h2>
          {data.latest.length === 0 ? (
            <p className="text-sm text-muted-foreground">{V.noProjects}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{C2.project}</TableHead>
                  <TableHead>{C2.lastRun}</TableHead>
                  <TableHead>{C2.status}</TableHead>
                  <TableHead className="text-right">{C2.open}</TableHead>
                  <TableHead className="text-right">{C2.accepted}</TableHead>
                  <TableHead>{C2.signedOff}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.latest.map((l) => (
                  <TableRow key={l.projectId}>
                    <TableCell className="font-medium">{l.project}</TableCell>
                    <TableCell className="text-sm">
                      {l.runId && l.startedAt ? (
                        <Link href={runHref(l.projectId, l.runId)} className="font-medium text-brand hover:underline">
                          {formatDateTime(l.startedAt, tz)}
                        </Link>
                      ) : (
                        V.noRunInRange
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={l.status} />
                    </TableCell>
                    <TableCell className="text-right text-sm">{formatCount(l.defectsOpen)}</TableCell>
                    <TableCell className="text-right text-sm">{formatCount(l.defectsAccepted)}</TableCell>
                    <TableCell className="text-sm">{l.signedOff === null ? <Minus className="size-4 text-muted-foreground" aria-label={t.common.none} /> : <SignedOff yes={l.signedOff} />}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      ) : null}

      {def.layout.statusOverTime ? (
        <section className="space-y-3 rounded-md border bg-surface p-5 break-inside-avoid-page">
          <h2 className="text-lg font-semibold">{V.widgets.statusOverTime}</h2>
          <StackedBars rows={data.statusOverTime.map((r) => ({ label: `${r.day} · ${r.project}`, counts: r.counts }))} series={STATUS_SERIES} emptyText={V.noRuns} />
        </section>
      ) : null}

      {def.layout.defectsOverTime ? (
        <section className="space-y-3 rounded-md border bg-surface p-5 break-inside-avoid-page">
          <h2 className="text-lg font-semibold">{V.widgets.defectsOverTime}</h2>
          <StackedBars rows={data.defectsOverTime.map((r) => ({ label: r.day, counts: r.counts }))} series={TYPE_SERIES} emptyText={V.noDefects} />
        </section>
      ) : null}

      {def.layout.topFailingChecks ? (
        <section className="space-y-3 rounded-md border bg-surface p-5 break-inside-avoid-page">
          <h2 className="text-lg font-semibold">{V.widgets.topFailingChecks}</h2>
          {data.topFailingChecks.length === 0 ? (
            <p className="text-sm text-muted-foreground">{V.noFailing}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{C2.check}</TableHead>
                  <TableHead>{C2.project}</TableHead>
                  <TableHead className="text-right">{C2.failedRuns}</TableHead>
                  <TableHead className="text-right">{C2.erroredRuns}</TableHead>
                  <TableHead>{C2.lastFailure}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.topFailingChecks.map((c) => (
                  <TableRow key={`${c.projectId}|${c.checkName}`}>
                    <TableCell className="font-mono text-sm">{c.checkName}</TableCell>
                    <TableCell className="text-sm">{c.project}</TableCell>
                    <TableCell className="text-right text-sm">{formatCount(c.failedRuns)}</TableCell>
                    <TableCell className="text-right text-sm">{formatCount(c.erroredRuns)}</TableCell>
                    <TableCell className="text-sm">{formatDateTime(c.lastFailedAt, tz)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      ) : null}

      {def.layout.runsList ? (
        <section className="space-y-3 rounded-md border bg-surface p-5">
          <h2 className="text-lg font-semibold">{V.widgets.runsList}</h2>
          {data.runsList.length < data.runsTotal ? (
            <p className="text-xs text-muted-foreground">
              {V.runsCapped(formatCount(data.runsList.length), formatCount(data.runsTotal))}
            </p>
          ) : null}
          {data.runsList.length === 0 ? (
            <p className="text-sm text-muted-foreground">{V.noRuns}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{C2.started}</TableHead>
                  <TableHead>{C2.project}</TableHead>
                  <TableHead>{C2.trigger}</TableHead>
                  <TableHead>{C2.status}</TableHead>
                  <TableHead className="text-right">{C2.open}</TableHead>
                  <TableHead className="text-right">{C2.accepted}</TableHead>
                  <TableHead>{C2.signedOff}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.runsList.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm whitespace-nowrap">
                      <Link href={runHref(r.projectId, r.id)} className="font-medium text-brand hover:underline">
                        {formatDateTime(r.startedAt, tz)}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{r.project}</TableCell>
                    <TableCell className="text-xs">{r.trigger === 'MANUAL' ? t.report.manual : t.report.scheduled}</TableCell>
                    <TableCell>
                      <StatusBadge status={r.status} />
                    </TableCell>
                    <TableCell className="text-right text-sm">{formatCount(r.defectsOpen)}</TableCell>
                    <TableCell className="text-right text-sm">{formatCount(r.defectsAccepted)}</TableCell>
                    <TableCell className="text-sm"><SignedOff yes={r.signedOff} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      ) : null}
    </section>
  );
}

function SignedOff({ yes }: { yes: boolean }) {
  return yes ? (
    <span className="inline-flex items-center gap-1 text-status-pass">
      <CheckCircle2 className="size-4" aria-hidden />
      {V.signedOffYes}
    </span>
  ) : (
    <span className="text-muted-foreground">{V.signedOffNo}</span>
  );
}
