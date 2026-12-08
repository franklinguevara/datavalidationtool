import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/AutoRefresh';
import { RunsHistory } from '@/components/RunsHistory';
import { Pager } from '@/components/RunsTable';
import { IssueList } from '@/components/SqlFilePicker';
import { oracleEnabled } from '@/lib/connectors/oracle';
import { formatDateTime } from '@/lib/format';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { getProjectDetail, listRuns, readerProjectView } from '@/lib/repos/projects';
import { projectReaders } from '@/lib/repos/members';
import { listRules } from '@/lib/repos/reports';
import { authorize, projectScope } from '@/lib/repos/scope';
import { pageParam } from '@/lib/validation/project';
import { ChecksTable } from './ChecksTable';
import { DatabaseCards } from './DatabaseCards';
import { ProjectHeader } from './ProjectHeader';
import { ReadOnlyProject } from './ReadOnlyProject';
import { AcceptedDifferences } from './AcceptedDifferences';

export const dynamic = 'force-dynamic';

export default async function ProjectPage({ params, searchParams }: PageProps<'/bu/[slug]/projects/[id]'>) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'project:read', await projectScope(id)));
  if (scope.buSlug !== slug) notFound();
  const project = await getProjectDetail(scope.projectId);
  if (!project) notFound();
  const projectPath = `/bu/${slug}/projects/${project.id}`;
  const runs = can(actor, 'report:read', scope)
    ? await listRuns(project.id, pageParam(typeof sp.page === 'string' ? sp.page : null))
    : null;
  // Readers (and System Admins in an archived BU) get the read-only overview (P2 §1.3 note).
  if (!can(actor, 'project:update', scope)) {
    return <ReadOnlyProject project={readerProjectView(project)} runs={runs} projectPath={projectPath} buSlug={slug} />;
  }
  const { SOURCE: source, TARGET: target } = project.connections;
  const readers = can(actor, 'member:read', scope) ? await projectReaders(project.id) : null;
  const rules = await listRules(project.id);

  const allErrors = [
    ...project.parse.source.errors.map((e) => ({ ...e, side: 'SOURCE' as const })),
    ...(project.parse.target?.errors ?? []).map((e) => ({ ...e, side: 'TARGET' as const })),
    ...project.parse.pairing.errors,
  ];
  const blockedReason = allErrors.length ? 'Fix the queries files before running' : null;

  return (
    <section className="space-y-8">
      <AutoRefresh active={Boolean(project.runningRunId)} />
      <nav className="text-sm text-muted-foreground">
        <Link href={`/bu/${slug}/projects`} className="underline-offset-4 hover:underline">
          Projects
        </Link>{' '}
        / {project.name}
      </nav>

      <ProjectHeader
        project={project}
        snowflake={source?.engine === 'SNOWFLAKE' || target?.engine === 'SNOWFLAKE'}
        running={Boolean(project.runningRunId)}
        blockedReason={blockedReason}
      />

      {project.runningRunId && (
        <p role="status" className="rounded-md border border-status-running/40 bg-status-running-bg p-3 text-sm text-status-running">
          A run is in progress.{' '}
          <Link href={`${projectPath}/runs/${project.runningRunId}`} className="underline">
            View it
          </Link>
          . This page refreshes every 5 seconds.
        </p>
      )}

      {allErrors.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-status-fail">Runs are blocked until these problems in the queries files are fixed:</p>
          <IssueList issues={allErrors} kind="error" />
        </div>
      )}
      <IssueList issues={project.parse.pairing.warnings} kind="warning" />

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Databases</h2>
        <DatabaseCards
          projectId={project.id}
          timezone={project.timezone}
          connections={project.connections}
          checkCounts={{ SOURCE: project.parse.source.checks, TARGET: project.parse.target?.checks ?? null }}
          oracleEnabled={oracleEnabled()}
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Checks ({project.checks.length})</h2>
        <ChecksTable projectId={project.id} checks={project.checks} sourceLabel={source?.label ?? 'Source'} targetLabel={target?.label ?? 'Target'} />
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Accepted differences ({rules.length})</h2>
        <AcceptedDifferences projectId={project.id} rules={rules} canManage={can(actor, 'defect:accept', scope)} />
      </section>

      {readers ? (
        <section className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-semibold">Report Readers ({readers.length})</h2>
            <Link href={`/bu/${slug}/members`} className="text-sm underline underline-offset-4">
              Manage members
            </Link>
          </div>
          {readers.length ? (
            <ul className="text-sm">
              {readers.map((r) => (
                <li key={r.id}>
                  {r.name} <span className="text-muted-foreground">({r.email}{r.status === 'DISABLED' ? ', disabled' : ''})</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No Report Readers are assigned to this project.</p>
          )}
        </section>
      ) : null}

      <section className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold">Runs</h2>
          {project.enabled && project.nextRuns[0] && (
            <p className="text-sm text-muted-foreground">Next scheduled run: {formatDateTime(project.nextRuns[0], project.timezone)}</p>
          )}
        </div>
        {runs ? (
          <>
            <RunsHistory basePath={projectPath} runs={runs.runs} timezone={project.timezone} canDelete={can(actor, 'report:delete', scope)} />
            <Pager page={runs.page} pageSize={runs.pageSize} total={runs.total} href={(p) => `${projectPath}?page=${p}`} />
          </>
        ) : null}
      </section>
    </section>
  );
}
