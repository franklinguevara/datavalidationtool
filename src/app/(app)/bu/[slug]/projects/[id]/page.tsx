import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BusinessCalendarSetting } from '@/components/flows/BusinessCalendarSetting';
import { FlowBoard } from '@/components/flows/FlowBoard';
import { FlowsPanel } from '@/components/flows/FlowsPanel';
import { ProjectTypeSetting } from '@/components/flows/ProjectTypeSetting';
import { ReadinessPanel } from '@/components/flows/ReadinessPanel';
import { TriagePanel } from '@/components/flows/TriagePanel';
import { MonitorsBoard } from '@/components/monitors/MonitorsBoard';
import { ProjectTabs, type TabDef } from '@/components/projects/ProjectTabs';
import { RunsHistory } from '@/components/RunsHistory';
import { Pager } from '@/components/RunsTable';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { ConnectionsPanel } from '@/components/workspace/ConnectionsPanel';
import { QuerySetsPanel } from '@/components/workspace/QuerySetsPanel';
import { RuleSetsPanel } from '@/components/workspace/RuleSetsPanel';
import { SuggestionsPanel } from '@/components/workspace/SuggestionsPanel';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { env } from '@/lib/env';
import { listConnections } from '@/lib/repos/connections';
import { listFlowsForPanel } from '@/lib/repos/flows';
import { getBusinessCalendar } from '@/lib/repos/readiness';
import { assignableOwners, openTriageCount } from '@/lib/repos/triage';
import { projectReaders } from '@/lib/repos/members';
import { getProjectDetail, listRuns, projectOverviewFacts } from '@/lib/repos/projects';
import { listQuerySets } from '@/lib/repos/query-sets';
import { listRuleSets } from '@/lib/repos/rule-sets';
import { authorize, projectScope } from '@/lib/repos/scope';
import { listSuggestions } from '@/lib/repos/suggestions';
import { pageParam } from '@/lib/validation/project';
import { WorkspaceHeader } from './WorkspaceHeader';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Project' };

/**
 * Project workspace (MR §12.2): Monitors (default) · Connections · Query sets · Rule sets · Rule suggestions ·
 * Runs · Settings. Each tab renders only for actors holding its read permission; Report Readers get the
 * monitors board, connection summaries and runs (no SQL, no rule YAML). The APIs check every action again.
 */
export default async function ProjectPage({ params, searchParams }: PageProps<'/bu/[slug]/projects/[id]'>) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'project:read', await projectScope(id)));
  if (scope.buSlug !== slug) notFound();
  const project = await getProjectDetail(scope.projectId);
  if (!project) notFound();
  const projectPath = `/bu/${slug}/projects/${project.id}`;
  const W = t.workspace;

  const may = {
    monitors: can(actor, 'monitor:read', scope),
    connections: can(actor, 'connection:readSummary', scope),
    querySets: can(actor, 'querySet:read', scope),
    ruleSets: can(actor, 'ruleSet:read', scope),
    suggestions: can(actor, 'suggestion:review', scope),
    runs: can(actor, 'report:read', scope),
    members: can(actor, 'member:read', scope),
    // FH §7: parallel environment projects add the flow board (default tab) and flows.
    flows: project.type === 'PARALLEL_ENVIRONMENT' && can(actor, 'flow:read', scope),
  };
  const [connections, querySets, ruleSets, suggestions, runs, readers, facts, flows, triageOpen, owners, calendar] = await Promise.all([
    may.connections ? listConnections(project.id) : null,
    may.querySets ? listQuerySets(project.id) : null,
    may.ruleSets ? listRuleSets(project.id) : null,
    may.suggestions ? listSuggestions(project.id) : null,
    may.runs ? listRuns(project.id, pageParam(typeof sp.page === 'string' ? sp.page : null)) : null,
    may.members ? projectReaders(project.id) : null,
    projectOverviewFacts(project.id),
    may.flows ? listFlowsForPanel(project.id) : null,
    may.flows ? openTriageCount(project.id) : 0,
    may.flows && can(actor, 'triage:update', scope) ? assignableOwners(scope.buId) : [],
    may.flows && may.members ? getBusinessCalendar(project.id) : null,
  ]);

  const tabs: TabDef[] = [];
  if (may.flows) {
    tabs.push({ value: 'board', label: W.tabs.board, content: <FlowBoard projectId={project.id} projectPath={projectPath} timezone={project.timezone} /> });
  }
  if (may.monitors) {
    tabs.push({
      value: 'monitors',
      label: W.tabs.monitors,
      content: (
        <MonitorsBoard
          projectId={project.id}
          projectPath={projectPath}
          timezone={project.timezone}
          canManage={can(actor, 'monitor:create', scope)}
          canRun={can(actor, 'monitor:run', scope)}
        />
      ),
    });
  }
  if (connections) {
    tabs.push({
      value: 'connections',
      label: W.tabs.connections,
      count: connections.length,
      content: (
        <ConnectionsPanel
          projectId={project.id}
          buId={scope.buId}
          connections={connections}
          canManage={can(actor, 'connection:update', scope)}
          maxConcurrency={env().DVT_MAX_CONNECTION_CONCURRENCY}
          monitorsPath={`${projectPath}/monitors`}
        />
      ),
    });
  }
  if (querySets) {
    tabs.push({
      value: 'query-sets',
      label: W.tabs.querySets,
      count: querySets.length,
      content: <QuerySetsPanel projectId={project.id} querySets={querySets} basePath={projectPath} canManage={can(actor, 'querySet:create', scope)} />,
    });
  }
  if (ruleSets) {
    tabs.push({
      value: 'rule-sets',
      label: W.tabs.ruleSets,
      count: ruleSets.length,
      content: <RuleSetsPanel projectId={project.id} ruleSets={ruleSets} basePath={projectPath} canManage={can(actor, 'ruleSet:create', scope)} />,
    });
  }
  if (flows) {
    tabs.push({
      value: 'flows',
      label: W.tabs.flows,
      count: flows.length,
      content: <FlowsPanel projectId={project.id} flows={flows} basePath={projectPath} canManage={can(actor, 'flow:edit', scope)} />,
    });
  }
  if (flows) {
    tabs.push({
      value: 'triage',
      label: W.tabs.triage,
      count: triageOpen,
      content: (
        <TriagePanel
          projectId={project.id}
          projectPath={projectPath}
          timezone={project.timezone}
          canEdit={can(actor, 'triage:update', scope)}
          owners={owners.map((o) => ({ id: o.id, name: o.name }))}
          currentUserId={actor.user?.id ?? null}
        />
      ),
    });
    tabs.push({
      value: 'readiness',
      label: W.tabs.readiness,
      content: <ReadinessPanel projectId={project.id} projectPath={projectPath} timezone={project.timezone} canEdit={can(actor, 'flow:edit', scope)} canExport={can(actor, 'readiness:export', scope)} />,
    });
  }
  if (suggestions) {
    tabs.push({
      value: 'suggestions',
      label: W.tabs.suggestions,
      count: suggestions.open,
      content: <SuggestionsPanel data={suggestions} basePath={projectPath} timezone={project.timezone} canAccept={can(actor, 'ruleSet:update', scope)} />,
    });
  }
  if (runs) {
    tabs.push({
      value: 'runs',
      label: W.tabs.runs,
      count: runs.total,
      content: (
        <>
          <h2 className="sr-only">{W.tabs.runs}</h2>
          <RunsHistory basePath={projectPath} runs={runs.runs} timezone={project.timezone} canDelete={can(actor, 'report:delete', scope)} />
          <Pager page={runs.page} pageSize={runs.pageSize} total={runs.total} href={(p) => `${projectPath}?tab=runs&page=${p}`} />
        </>
      ),
    });
  }
  if (readers) {
    tabs.push({
      value: 'settings',
      label: W.tabs.settings,
      content: (
        <>
        <ProjectTypeSetting projectId={project.id} type={project.type} canChange={can(actor, 'project:changeType', scope)} />
        {calendar ? <BusinessCalendarSetting projectId={project.id} calendar={calendar} canEdit={can(actor, 'flow:edit', scope)} /> : null}
        <section aria-labelledby="readers-heading" className="max-w-2xl space-y-2 rounded-md border bg-surface p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 id="readers-heading" className="font-semibold">
              {t.project.readers(readers.length)}
            </h2>
            <Link href={`/bu/${slug}/members`} className="text-sm font-medium text-brand hover:underline">
              {t.project.manageMembers}
            </Link>
          </div>
          {readers.length ? (
            <ul className="divide-y text-sm">
              {readers.map((r) => (
                <li key={r.id} className="py-2">
                  <span className="font-medium">{r.name}</span>{' '}
                  <span className="text-muted-foreground">
                    {r.email}
                    {r.status === 'DISABLED' ? ` · ${t.project.disabled}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t.project.noReaders}</p>
          )}
        </section>
        </>
      ),
    });
  }

  return (
    <section className="space-y-6">
      <Breadcrumbs items={[{ label: project.bu.name, href: `/bu/${slug}/projects` }, { label: t.projects.title, href: `/bu/${slug}/projects` }, { label: project.name }]} />
      <WorkspaceHeader
        project={project}
        latestStatus={facts.latest?.status ?? null}
        runCount={facts.runCount}
        newMonitorHref={can(actor, 'monitor:create', scope) ? `${projectPath}/monitors/new` : null}
        canDelete={can(actor, 'project:delete', scope)}
        canDuplicate={can(actor, 'project:create', scope)}
      />
      {!querySets && connections ? <p className="text-sm text-muted-foreground">{W.readerNote}</p> : null}
      <ProjectTabs initial={typeof sp.tab === 'string' ? sp.tab : undefined} tabs={tabs} />
    </section>
  );
}
