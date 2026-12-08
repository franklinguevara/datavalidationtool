import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/AutoRefresh';
import { CheckComments } from '@/components/Comments';
import { DefectReview } from '@/components/DefectReview';
import { DefectTable, defectTypeLabel } from '@/components/DefectTable';
import { RunActions } from '@/components/RunActions';
import { NativeSelect } from '@/components/NativeSelect';
import { PrintButton } from '@/components/PrintButton';
import { Pager } from '@/components/RunsTable';
import { StatusBadge } from '@/components/StatusBadge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DEFECT_TYPES } from '@/lib/compare/types';
import { connectionTarget, ENGINE_LABELS, formatCount, formatDateTime, formatDuration } from '@/lib/format';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { getRun, listDefects } from '@/lib/repos/projects';
import { authorize, runScope } from '@/lib/repos/scope';
import type { SnapshotConnection } from '@/lib/runs/snapshot';
import { defectQuerySchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

const PRINT_DEFECTS = 100;

const str = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

export default async function RunReportPage({ params, searchParams }: PageProps<'/bu/[slug]/projects/[id]/runs/[runId]'>) {
  const { slug, id, runId } = await params;
  const sp = await searchParams;
  const { actor } = await pageActor();
  // Scope from the run itself (P2 §4 rule 2); the URL's BU and project must match it.
  const scope = await guard(async () => authorize(actor, 'report:read', await runScope(runId)));
  if (scope.projectId !== id || scope.buSlug !== slug) notFound();
  const run = await getRun(scope.runId);
  if (!run) notFound();
  const canExport = can(actor, 'report:export', scope);
  const tz = run.project.timezone;
  const print = str(sp.print) === '1' && canExport;

  // Selected check: ?check=… or the first failing/erroring one (results are sorted failing first).
  const selected = run.results.find((r) => r.id === str(sp.check)) ?? run.results.find((r) => r.status !== 'PASS') ?? null;
  const q = defectQuerySchema.safeParse({ type: str(sp.type), column: str(sp.column), status: str(sp.status), page: str(sp.page) });
  const filter: { type?: string; column?: string; status?: 'OPEN' | 'ACCEPTED'; page: number } = q.success ? q.data : { page: 1 };
  // Defects exist for checks that failed when run (their effective status may be ACCEPTED).
  const defects = !print && selected && selected.rawStatus === 'FAIL' ? await listDefects(run.id, selected.id, filter) : null;
  const canAccept = can(actor, 'defect:accept', scope);
  const canComment = can(actor, 'defect:comment', scope);
  const canSignOff = can(actor, 'report:signOff', scope);
  // Revoke: the signer, or whoever manages the BU (D-070).
  const canRevoke = Boolean(run.signOff) && canSignOff && (run.signOff?.signedById === actor.user?.id || can(actor, 'member:updateRole', scope));
  // Print view: every failing/erroring check with its first PRINT_DEFECTS defects.
  const printDetails = print
    ? await Promise.all(
        run.results
          .filter((r) => r.status !== 'PASS')
          .map(async (r) => ({ r, defects: r.rawStatus === 'FAIL' ? (await listDefects(run.id, r.id, { pageSize: PRINT_DEFECTS })).defects : [] })),
      )
    : [];

  const projectPath = `/bu/${slug}/projects/${id}`;
  const base = `${projectPath}/runs/${run.id}`;
  const checkHref = (checkId: string) => `${base}?check=${checkId}#check-detail`;
  const pageHref = (page: number) => {
    const u = new URLSearchParams();
    if (selected) u.set('check', selected.id);
    if (filter.type) u.set('type', filter.type);
    if (filter.column) u.set('column', filter.column);
    if (filter.status) u.set('status', filter.status);
    u.set('page', String(page));
    return `${base}?${u}#check-detail`;
  };

  return (
    <section className="space-y-8">
      <AutoRefresh active={!print && run.status === 'RUNNING'} />
      <nav className="text-sm text-muted-foreground print:hidden">
        <Link href={`/bu/${slug}/projects`} className="underline-offset-4 hover:underline">
          Projects
        </Link>{' '}
        /{' '}
        <Link href={projectPath} className="underline-offset-4 hover:underline">
          {run.project.name}
        </Link>{' '}
        / Run report
      </nav>

      <header className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">Run report</h1>
          <StatusBadge status={run.status} className="text-sm" />
          {run.rawStatus !== run.status ? <span className="text-sm text-muted-foreground">Originally: {run.rawStatus.toLowerCase()}</span> : null}
        </div>
        {run.signOff ? (
          <div role="status" className="rounded-md border border-status-pass/40 bg-status-pass-bg p-3 text-sm text-status-pass">
            <p className="font-medium">
              ✓ Signed off by {run.signOff.signedBy} on {formatDateTime(run.signOff.signedAt, tz)}
            </p>
            <p className="mt-1 whitespace-pre-wrap">{run.signOff.note}</p>
          </div>
        ) : null}
        {run.statusReason && <p className="text-sm text-muted-foreground">{run.statusReason}</p>}
        <dl className="grid max-w-3xl grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Project</dt>
          <dd>{run.project.name}</dd>
          <dt className="text-muted-foreground">Trigger</dt>
          <dd>{run.trigger === 'MANUAL' ? 'Manual' : 'Scheduled'}</dd>
          <dt className="text-muted-foreground">Started</dt>
          <dd>{formatDateTime(run.startedAt, tz)}</dd>
          <dt className="text-muted-foreground">Finished</dt>
          <dd>{run.status === 'RUNNING' ? 'In progress (refreshing every 5 s)' : formatDateTime(run.finishedAt, tz)}</dd>
          <dt className="text-muted-foreground">Duration</dt>
          <dd>{formatDuration(run.durationMs)}</dd>
          <dt className="text-muted-foreground">Source</dt>
          <dd>
            <SnapshotConn c={run.snapshot?.source ?? null} />
          </dd>
          <dt className="text-muted-foreground">Target</dt>
          <dd>
            <SnapshotConn c={run.snapshot?.target ?? null} />
          </dd>
        </dl>
        <div className="flex flex-wrap gap-3">
          <Stat label="Checks" value={run.checksTotal} />
          <Stat label="Passed" value={run.checksPassed} />
          <Stat label="Failed" value={run.checksFailed} />
          <Stat label="Errored" value={run.checksErrored} />
          <Stat label="Defects" value={run.defectsTotal} />
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          {print ? (
            <>
              <PrintButton />
              <Link href={base} className={buttonVariants({ variant: 'outline' })}>
                Back to the interactive report
              </Link>
            </>
          ) : (
            <>
              <RunActions
                runId={run.id}
                status={run.status}
                signedOff={Boolean(run.signOff)}
                canSignOff={canSignOff}
                canRevoke={canRevoke}
                canDelete={can(actor, 'report:delete', scope)}
                afterDelete={projectPath}
              />
            </>
          )}
          {!print && canExport ? (
            <>
              <a href={`/api/runs/${run.id}/defects.csv`} className={buttonVariants({ variant: 'outline' })} download>
                Download CSV (all defects)
              </a>
              <a href={`/api/runs/${run.id}/report.json`} className={buttonVariants({ variant: 'outline' })} download>
                Download JSON report
              </a>
              <Link href={`${base}?print=1`} className={buttonVariants({ variant: 'outline' })}>
                Print view
              </Link>
            </>
          ) : null}
        </div>
        {print && <p className="text-xs text-muted-foreground">Printed {formatDateTime(new Date(), tz)}. Defect lists show the first {PRINT_DEFECTS} per check; the CSV export has all of them.</p>}
      </header>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Checks</h2>
        {run.results.length === 0 ? (
          <p className="text-sm text-muted-foreground">{run.status === 'RUNNING' ? 'No checks have finished yet.' : 'No checks ran.'}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Check</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Source rows</TableHead>
                <TableHead className="text-right">Target rows</TableHead>
                <TableHead>Defects</TableHead>
                <TableHead>Durations (source / target)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {run.results.map((r) => (
                <TableRow key={r.id} className={!print && r.id === selected?.id ? 'bg-muted/60' : undefined}>
                  <TableCell>
                    {print ? (
                      <span className="font-mono text-sm">{r.checkName}</span>
                    ) : (
                      <Link href={checkHref(r.id)} className="font-mono text-sm underline-offset-4 hover:underline" aria-current={r.id === selected?.id || undefined}>
                        {r.checkName}
                      </Link>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={r.status} />
                  </TableCell>
                  <TableCell className="text-right text-sm">{formatCount(r.sourceRowCount)}</TableCell>
                  <TableCell className="text-right text-sm">{formatCount(r.targetRowCount)}</TableCell>
                  <TableCell className="text-xs">
                    {r.defectCount === 0
                      ? '—'
                      : DEFECT_TYPES.filter((t) => r.defectSummary[t])
                          .map((t) => `${defectTypeLabel(t)}: ${formatCount(r.defectSummary[t])}`)
                          .join(' · ')}
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap">
                    {formatDuration(r.sourceDurationMs)} / {formatDuration(r.targetDurationMs)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {printDetails.map(({ r, defects: list }) => (
        <section key={r.id} className="space-y-2 break-inside-avoid-page">
          <h2 className="flex items-center gap-3 text-base font-semibold">
            <span className="font-mono">{r.checkName}</span> <StatusBadge status={r.status} />
          </h2>
          {r.rawStatus === 'ERROR' ? (
            <p className="text-sm whitespace-pre-wrap">{r.errorMessage ?? 'Unknown error'}</p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                {list.length < r.defectCount
                  ? `Showing first ${formatCount(list.length)} of ${formatCount(r.defectCount)} defects.`
                  : `${formatCount(r.defectCount)} defects.`}
              </p>
              <DefectTable defects={list} />
            </>
          )}
        </section>
      ))}

      {!print && selected && (
        <section id="check-detail" className="scroll-mt-4 space-y-3">
          <h2 className="flex items-center gap-3 text-lg font-semibold">
            <span className="font-mono">{selected.checkName}</span> <StatusBadge status={selected.status} />
          </h2>
          {selected.status === 'ERROR' && (
            <div role="alert" className="rounded-md border border-status-error/40 bg-status-error-bg p-3 text-sm text-status-error">
              {selected.errorSide && <p className="font-medium">Error on the {selected.errorSide === 'SOURCE' ? 'source' : selected.errorSide === 'TARGET' ? 'target' : 'comparison'} side</p>}
              <p className="whitespace-pre-wrap">{selected.errorMessage ?? 'Unknown error'}</p>
            </div>
          )}
          {selected.status === 'PASS' && <p className="text-sm text-status-pass">✓ Source and target results match.</p>}
          {selected.status === 'ACCEPTED' && <p className="text-sm text-status-accepted">≈ Every defect of this check is accepted ({formatCount(selected.defectsAccepted)}).</p>}
          {!defects && <CheckComments checkResultId={selected.id} checkName={selected.checkName} canComment={canComment} />}
          {defects && (
            <>
              {selected.defectsStored < selected.defectCount && (
                <p role="status" className="rounded-md border border-status-error/40 bg-status-error-bg p-2 text-sm text-status-error">
                  Showing first {formatCount(selected.defectsStored)} of {formatCount(selected.defectCount)} defects.
                </p>
              )}
              <form method="get" action={`${base}#check-detail`} className="flex flex-wrap items-end gap-3">
                <input type="hidden" name="check" value={selected.id} />
                <div className="space-y-1">
                  <label htmlFor="defect-type" className="text-xs font-medium">
                    Type
                  </label>
                  <NativeSelect id="defect-type" name="type" defaultValue={filter.type ?? ''} className="w-52">
                    <option value="">All types</option>
                    {DEFECT_TYPES.filter((t) => selected.defectSummary[t]).map((t) => (
                      <option key={t} value={t}>
                        {defectTypeLabel(t)} ({formatCount(selected.defectSummary[t])})
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1">
                  <label htmlFor="defect-column" className="text-xs font-medium">
                    Column
                  </label>
                  <Input id="defect-column" name="column" defaultValue={filter.column ?? ''} placeholder="Column name contains…" className="w-56" />
                </div>
                <div className="space-y-1">
                  <label htmlFor="defect-status" className="text-xs font-medium">
                    Status
                  </label>
                  <NativeSelect id="defect-status" name="status" defaultValue={filter.status ?? ''} className="w-36">
                    <option value="">Open and accepted</option>
                    <option value="OPEN">Open</option>
                    <option value="ACCEPTED">Accepted</option>
                  </NativeSelect>
                </div>
                <Button type="submit" variant="outline">
                  Filter
                </Button>
                {(filter.type || filter.column || filter.status) && (
                  <Link href={checkHref(selected.id)} className="pb-1.5 text-sm underline">
                    Clear filters
                  </Link>
                )}
              </form>
              <p className="text-xs text-muted-foreground">{formatCount(defects.total)} matching defects</p>
              <DefectReview
                runId={run.id}
                checkResultId={selected.id}
                checkName={selected.checkName}
                defects={defects.defects}
                typeFilter={filter.type ?? null}
                canAccept={canAccept}
                canComment={canComment}
                finished={run.status !== 'RUNNING'}
              />
              <Pager page={defects.page} pageSize={defects.pageSize} total={defects.total} href={pageHref} />
            </>
          )}
        </section>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="min-w-24 rounded-lg border px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold">{formatCount(value)}</p>
    </div>
  );
}

function SnapshotConn({ c }: { c: SnapshotConnection | null }) {
  if (!c) return <>—</>;
  return (
    <>
      {c.label} · {ENGINE_LABELS[c.engine] ?? c.engine} · <span className="font-mono text-xs">{connectionTarget(c)}</span>
      {c.connectionType === 'SSH_TUNNEL' && <> · via SSH {c.sshHost}</>}
    </>
  );
}
