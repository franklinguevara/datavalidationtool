import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/AutoRefresh';
import { Pager, RunsTable } from '@/components/RunsTable';
import { IssueList } from '@/components/SqlFilePicker';
import { oracleEnabled } from '@/lib/connectors/oracle';
import { formatDateTime } from '@/lib/format';
import { getProjectDetail, listRuns } from '@/lib/projects/service';
import { pageParam } from '@/lib/validation/project';
import { ChecksTable } from './ChecksTable';
import { DatabaseCards } from './DatabaseCards';
import { ProjectHeader } from './ProjectHeader';

export const dynamic = 'force-dynamic';

export default async function ProjectPage({ params, searchParams }: PageProps<'/projects/[id]'>) {
  const { id } = await params;
  const sp = await searchParams;
  const project = await getProjectDetail(id);
  if (!project) notFound();
  const runs = await listRuns(id, pageParam(typeof sp.page === 'string' ? sp.page : null));
  const { SOURCE: source, TARGET: target } = project.connections;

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
        <Link href="/" className="underline-offset-4 hover:underline">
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
        <p role="status" className="rounded-md border border-blue-300 bg-blue-50 p-3 text-sm text-blue-900">
          A run is in progress.{' '}
          <Link href={`/projects/${project.id}/runs/${project.runningRunId}`} className="underline">
            View it
          </Link>
          . This page refreshes every 5 seconds.
        </p>
      )}

      {allErrors.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-red-800">Runs are blocked until these problems in the queries files are fixed:</p>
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
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-semibold">Runs</h2>
          {project.enabled && project.nextRuns[0] && (
            <p className="text-sm text-muted-foreground">Next scheduled run: {formatDateTime(project.nextRuns[0], project.timezone)}</p>
          )}
        </div>
        <RunsTable projectId={project.id} runs={runs.runs} timezone={project.timezone} />
        <Pager page={runs.page} pageSize={runs.pageSize} total={runs.total} href={(p) => `/projects/${project.id}?page=${p}`} />
      </section>
    </section>
  );
}
