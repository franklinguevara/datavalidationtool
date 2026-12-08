import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PrintButton } from '@/components/PrintButton';
import { StackedBars } from '@/components/StackedBars';
import { StatusBadge } from '@/components/StatusBadge';
import { ViewEditorButton, WIDGET_LABELS } from '@/components/ViewEditor';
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

const STATUS_SERIES = [
  { key: 'PASSED', label: 'Passed', className: 'bg-status-pass' },
  { key: 'PASSED_WITH_EXCEPTIONS', label: 'Passed with exceptions', className: 'bg-status-accepted' },
  { key: 'FAILED', label: 'Failed', className: 'bg-status-fail' },
  { key: 'ERROR', label: 'Error', className: 'bg-status-error' },
  { key: 'SKIPPED', label: 'Skipped', className: 'bg-status-skipped' },
  { key: 'RUNNING', label: 'Running', className: 'bg-status-running' },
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
      return <p role="alert" className="text-sm">{e.message}</p>;
    }
    throw e;
  }
  const { view, data, projects } = result;
  const def = view.definition!;
  const canEdit = can(actor, 'view:update', scope);
  const base = `/bu/${slug}/views/${view.id}`;
  const editorProjects = canEdit && !print ? (await listProjects({ buId: scope.buId, projectIds: null })).map((p) => ({ id: p.id, name: p.name })) : [];
  const runHref = (projectId: string, runId: string) => `/bu/${slug}/projects/${projectId}/runs/${runId}`;

  return (
    <section className="space-y-6">
      <nav className="text-sm text-muted-foreground print:hidden">
        <Link href={`/bu/${slug}/views`} className="underline-offset-4 hover:underline">
          Saved views
        </Link>{' '}
        / {view.name}
      </nav>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">{view.name}</h1>
        {view.description ? <p className="text-sm text-muted-foreground">{view.description}</p> : null}
        <p className="text-sm text-muted-foreground">
          {formatDateTime(data.range.from, tz)} – {formatDateTime(data.range.to, tz)} · {formatCount(data.runsTotal)} runs
        </p>
        {projects.shown < projects.total ? (
          <p role="status" className="text-sm">
            Showing {projects.shown} of {projects.total} projects you have access to.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2 print:hidden">
          {print ? (
            <>
              <PrintButton />
              <Link href={base} className={buttonVariants({ variant: 'outline' })}>
                Back to the view
              </Link>
            </>
          ) : (
            <>
              {canEdit ? (
                <ViewEditorButton
                  label="Edit view"
                  variant="outline"
                  buId={scope.buId}
                  buSlug={slug}
                  projects={editorProjects}
                  view={{ id: view.id, name: view.name, description: view.description, visibility: view.visibility, definition: def }}
                />
              ) : null}
              <a href={`/api/views/${view.id}/export.csv?widget=latestStatus`} className={buttonVariants({ variant: 'outline' })} download>
                CSV: latest status
              </a>
              <a href={`/api/views/${view.id}/export.csv?widget=runsList`} className={buttonVariants({ variant: 'outline' })} download>
                CSV: runs
              </a>
              <Link href={`${base}?print=1`} className={buttonVariants({ variant: 'outline' })}>
                Print view
              </Link>
              {can(actor, 'view:delete', scope) ? <DeleteViewButton viewId={view.id} name={view.name} afterDelete={`/bu/${slug}/views`} /> : null}
            </>
          )}
        </div>
      </header>

      {def.layout.latestStatus ? (
        <section className="space-y-2 break-inside-avoid-page">
          <h2 className="text-lg font-semibold">{WIDGET_LABELS.latestStatus}</h2>
          {data.latest.length === 0 ? (
            <p className="text-sm text-muted-foreground">No projects.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Project</TableHead>
                  <TableHead>Last run</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Open defects</TableHead>
                  <TableHead className="text-right">Accepted</TableHead>
                  <TableHead>Signed off</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.latest.map((l) => (
                  <TableRow key={l.projectId}>
                    <TableCell className="font-medium">{l.project}</TableCell>
                    <TableCell className="text-sm">
                      {l.runId && l.startedAt ? (
                        <Link href={runHref(l.projectId, l.runId)} className="underline-offset-4 hover:underline">
                          {formatDateTime(l.startedAt, tz)}
                        </Link>
                      ) : (
                        'No run in range'
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={l.status} />
                    </TableCell>
                    <TableCell className="text-right text-sm">{formatCount(l.defectsOpen)}</TableCell>
                    <TableCell className="text-right text-sm">{formatCount(l.defectsAccepted)}</TableCell>
                    <TableCell className="text-sm">{l.signedOff === null ? '—' : l.signedOff ? '✓ Yes' : 'No'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      ) : null}

      {def.layout.statusOverTime ? (
        <section className="space-y-2 break-inside-avoid-page">
          <h2 className="text-lg font-semibold">{WIDGET_LABELS.statusOverTime}</h2>
          <StackedBars rows={data.statusOverTime.map((r) => ({ label: `${r.day} · ${r.project}`, counts: r.counts }))} series={STATUS_SERIES} emptyText="No runs in range." />
        </section>
      ) : null}

      {def.layout.defectsOverTime ? (
        <section className="space-y-2 break-inside-avoid-page">
          <h2 className="text-lg font-semibold">{WIDGET_LABELS.defectsOverTime}</h2>
          <StackedBars rows={data.defectsOverTime.map((r) => ({ label: r.day, counts: r.counts }))} series={TYPE_SERIES} emptyText="No defects in range." />
        </section>
      ) : null}

      {def.layout.topFailingChecks ? (
        <section className="space-y-2 break-inside-avoid-page">
          <h2 className="text-lg font-semibold">{WIDGET_LABELS.topFailingChecks}</h2>
          {data.topFailingChecks.length === 0 ? (
            <p className="text-sm text-muted-foreground">No failing checks in range.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Check</TableHead>
                  <TableHead>Project</TableHead>
                  <TableHead className="text-right">Failed runs</TableHead>
                  <TableHead className="text-right">Errored runs</TableHead>
                  <TableHead>Last failure</TableHead>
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
        <section className="space-y-2">
          <h2 className="text-lg font-semibold">{WIDGET_LABELS.runsList}</h2>
          {data.runsList.length < data.runsTotal ? (
            <p className="text-xs text-muted-foreground">
              Showing the latest {formatCount(data.runsList.length)} of {formatCount(data.runsTotal)} runs; the CSV has all of them.
            </p>
          ) : null}
          {data.runsList.length === 0 ? (
            <p className="text-sm text-muted-foreground">No runs in range.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Started</TableHead>
                  <TableHead>Project</TableHead>
                  <TableHead>Trigger</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Open defects</TableHead>
                  <TableHead className="text-right">Accepted</TableHead>
                  <TableHead>Signed off</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.runsList.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm whitespace-nowrap">
                      <Link href={runHref(r.projectId, r.id)} className="underline-offset-4 hover:underline">
                        {formatDateTime(r.startedAt, tz)}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{r.project}</TableCell>
                    <TableCell className="text-xs">{r.trigger === 'MANUAL' ? 'Manual' : 'Scheduled'}</TableCell>
                    <TableCell>
                      <StatusBadge status={r.status} />
                    </TableCell>
                    <TableCell className="text-right text-sm">{formatCount(r.defectsOpen)}</TableCell>
                    <TableCell className="text-right text-sm">{formatCount(r.defectsAccepted)}</TableCell>
                    <TableCell className="text-sm">{r.signedOff ? '✓ Yes' : 'No'}</TableCell>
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
