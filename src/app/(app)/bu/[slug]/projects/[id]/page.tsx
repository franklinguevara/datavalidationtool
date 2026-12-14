import { ArrowRight, ShieldAlert } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '@/components/AutoRefresh';
import { ProjectTabs } from '@/components/projects/ProjectTabs';
import { RuleSetEditor } from '@/components/rules/RuleSetEditor';
import { RunProgress, RunsHistory } from '@/components/RunsHistory';
import { Pager } from '@/components/RunsTable';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { IssueList } from '@/components/SqlFilePicker';
import { runDisplayStatus } from '@/components/status';
import { t } from '@/i18n/en';
import { oracleEnabled } from '@/lib/connectors/oracle-flag';
import { formatDateTime, formatRelative } from '@/lib/format';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { getProjectDetail, listRuns, projectOverviewFacts, readerProjectView } from '@/lib/repos/projects';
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
export const metadata: Metadata = { title: 'Project' };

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
  // Rule set (SPEC_MONITORS_AND_RULES §12.2): ruleSet:read to see it (never Report Readers), project:update
  // to edit. The API enforces the same permissions; this only decides what to render.
  const canEditRules = can(actor, 'project:update', scope);
  const rulesSection = can(actor, 'ruleSet:read', scope) ? <RuleSetEditor projectId={project.id} canEdit={canEditRules} timezone={project.timezone} /> : null;
  // Readers (and System Admins in an archived BU) get the read-only overview (P2 §1.3 note).
  if (!can(actor, 'project:update', scope)) {
    return <ReadOnlyProject project={readerProjectView(project)} runs={runs} projectPath={projectPath} buSlug={slug} buName={project.bu.name} rules={rulesSection} />;
  }
  const { SOURCE: source, TARGET: target } = project.connections;
  const readers = can(actor, 'member:read', scope) ? await projectReaders(project.id) : null;
  const rules = await listRules(project.id);

  const allErrors = [
    ...project.parse.source.errors.map((e) => ({ ...e, side: 'SOURCE' as const })),
    ...(project.parse.target?.errors ?? []).map((e) => ({ ...e, side: 'TARGET' as const })),
    ...project.parse.pairing.errors,
  ];
  const blockedReason = allErrors.length ? t.project.blocked : null;
  const facts = await projectOverviewFacts(project.id);
  const running = project.runningRunId ? facts.latest : null;
  const P = t.project;
  const now = new Date();

  return (
    <section className="space-y-6">
      <AutoRefresh active={Boolean(project.runningRunId)} />
      <Breadcrumbs items={[{ label: project.bu.name, href: `/bu/${slug}/projects` }, { label: t.projects.title, href: `/bu/${slug}/projects` }, { label: project.name }]} />

      <ProjectHeader
        project={project}
        snowflake={source?.engine === 'SNOWFLAKE' || target?.engine === 'SNOWFLAKE'}
        running={Boolean(project.runningRunId)}
        blockedReason={blockedReason}
        latestStatus={facts.latest ? runDisplayStatus(facts.latest) : null}
        nextRun={project.enabled && project.nextRuns[0] ? formatRelative(project.nextRuns[0], now) : null}
        runCount={facts.runCount}
        canManage={can(actor, 'project:update', scope)}
        canRun={can(actor, 'report:run', scope)}
      />

      {project.runningRunId ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-l-4 border-l-status-running bg-status-running-bg px-4 py-3">
          <div>
            <p className="font-semibold text-status-running">{P.runningTitle}</p>
            {running && running.id === project.runningRunId ? <RunProgress done={running.done} total={running.total} /> : null}
          </div>
          <Link href={`${projectPath}/runs/${project.runningRunId}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
            {P.viewRun}
            <ArrowRight className="size-4" aria-hidden />
          </Link>
        </div>
      ) : null}

      {allErrors.length > 0 && (
        <div className="space-y-2 rounded-md border border-l-4 border-l-status-fail bg-surface p-4">
          <p className="flex items-center gap-2 text-sm font-semibold text-status-fail">
            <ShieldAlert className="size-4" aria-hidden />
            {P.blockedTitle}
          </p>
          <IssueList issues={allErrors} kind="error" />
        </div>
      )}
      <IssueList issues={project.parse.pairing.warnings} kind="warning" />

      <section aria-labelledby="databases-heading" className="space-y-3">
        <h2 id="databases-heading" className="text-lg font-semibold">
          {P.databases}
        </h2>
        <DatabaseCards
          projectId={project.id}
          timezone={project.timezone}
          connections={project.connections}
          checkCounts={{ SOURCE: project.parse.source.checks, TARGET: project.parse.target?.checks ?? null }}
          oracleEnabled={oracleEnabled()}
        />
      </section>

      <ProjectTabs
        initial={typeof sp.tab === 'string' ? sp.tab : undefined}
        tabs={[
          {
            value: 'runs',
            label: P.tabs.runs,
            count: runs?.total,
            content: runs ? (
              <>
                <h2 className="sr-only">{P.tabs.runs}</h2>
                <RunsHistory basePath={projectPath} runs={runs.runs} timezone={project.timezone} canDelete={can(actor, 'report:delete', scope)} />
                <Pager page={runs.page} pageSize={runs.pageSize} total={runs.total} href={(p) => `${projectPath}?page=${p}`} />
              </>
            ) : null,
          },
          {
            value: 'checks',
            label: P.tabs.checks,
            count: project.checks.length,
            content: (
              <>
                <h2 className="sr-only">{P.tabs.checks}</h2>
                <ChecksTable projectId={project.id} checks={project.checks} sourceLabel={source?.label ?? P.db.source} targetLabel={target?.label ?? P.db.target} />
              </>
            ),
          },
          {
            value: 'accepted',
            label: P.tabs.accepted,
            count: rules.length,
            content: (
              <>
                <h2 className="sr-only">{P.tabCount(P.tabs.accepted, rules.length)}</h2>
                <AcceptedDifferences projectId={project.id} rules={rules} canManage={can(actor, 'defect:accept', scope)} />
              </>
            ),
          },
          ...(rulesSection ? [{ value: 'rules', label: t.ruleSet.tab, content: rulesSection }] : []),
          {
            value: 'settings',
            label: P.tabs.settings,
            content: (
              <div className="grid gap-4 lg:grid-cols-2">
                <section aria-labelledby="schedule-heading" className="space-y-2 rounded-md border bg-surface p-4">
                  <h2 id="schedule-heading" className="font-semibold">
                    {P.schedule}
                  </h2>
                  <p className="text-sm">{project.enabled ? project.scheduleSummary : P.paused}</p>
                  <h3 className="pt-2 text-sm font-medium text-muted-foreground">{P.nextRuns}</h3>
                  {project.enabled && project.nextRuns.length ? (
                    <ul className="space-y-1 text-sm tabular-nums">
                      {project.nextRuns.map((n) => (
                        <li key={String(n)}>
                          {formatDateTime(n, project.timezone)} <span className="text-muted-foreground">· {formatRelative(n, now)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">{P.noNextRuns}</p>
                  )}
                </section>
                {readers ? (
                  <section aria-labelledby="readers-heading" className="space-y-2 rounded-md border bg-surface p-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <h2 id="readers-heading" className="font-semibold">
                        {P.readers(readers.length)}
                      </h2>
                      <Link href={`/bu/${slug}/members`} className="text-sm font-medium text-brand hover:underline">
                        {P.manageMembers}
                      </Link>
                    </div>
                    {readers.length ? (
                      <ul className="divide-y text-sm">
                        {readers.map((r) => (
                          <li key={r.id} className="py-2">
                            <span className="font-medium">{r.name}</span>{' '}
                            <span className="text-muted-foreground">
                              {r.email}
                              {r.status === 'DISABLED' ? ` · ${P.disabled}` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-muted-foreground">{P.noReaders}</p>
                    )}
                  </section>
                ) : null}
              </div>
            ),
          },
        ]}
      />
    </section>
  );
}
