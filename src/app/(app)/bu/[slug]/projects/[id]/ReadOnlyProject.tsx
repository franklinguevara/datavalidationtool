import { ArrowRight, CalendarClock } from 'lucide-react';
import { EngineTag } from '@/components/EngineTag';
import { Pager, RunsTable } from '@/components/RunsTable';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { runDisplayStatus, StatusBadge } from '@/components/status';
import { t } from '@/i18n/en';
import { formatRelative } from '@/lib/format';
import type { listRuns, readerProjectView } from '@/lib/repos/projects';

type View = ReturnType<typeof readerProjectView>;
const P = t.project;

/**
 * Report Reader project overview (P2 §1.3 note, C8): checks list and connection summary
 * (label, engine, host, database), runs history. No SQL, no edit, test or run controls.
 */
export function ReadOnlyProject({
  project,
  runs,
  projectPath,
  buSlug,
  buName,
  rules,
}: {
  project: View;
  runs: Awaited<ReturnType<typeof listRuns>> | null;
  projectPath: string;
  buSlug: string;
  buName: string;
  /** Read-only rule set section, for actors with ruleSet:read but not project:update (e.g. an archived BU). */
  rules?: React.ReactNode;
}) {
  const latest = runs?.page === 1 ? runs.runs[0] : undefined;
  return (
    <section className="space-y-6">
      <Breadcrumbs items={[{ label: buName, href: `/bu/${buSlug}/projects` }, { label: t.projects.title, href: `/bu/${buSlug}/projects` }, { label: project.name }]} />
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{project.name}</h1>
          {latest ? <StatusBadge status={runDisplayStatus(latest)} size="lg" /> : null}
        </div>
        {project.description ? <p className="max-w-prose text-sm text-muted-foreground">{project.description}</p> : null}
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <CalendarClock className="size-4" aria-hidden />
          {project.enabled ? project.scheduleSummary : P.paused}
          {project.enabled && project.nextRuns[0] ? <span>· {P.nextRun(formatRelative(project.nextRuns[0]))}</span> : null}
        </p>
      </header>

      <section aria-labelledby="databases-heading" className="space-y-3">
        <h2 id="databases-heading" className="text-lg font-semibold">
          {P.databases}
        </h2>
        <div className="grid items-stretch gap-3 md:grid-cols-[1fr_auto_1fr]">
          {(['SOURCE', 'TARGET'] as const).map((role, i) => {
            const c = project.connections[role];
            return (
              <div key={role} className="contents">
                {i === 1 ? <ArrowRight className="hidden size-5 self-center text-muted-foreground md:block" aria-hidden /> : null}
                <div className="rounded-md border bg-surface p-4 text-sm">
                  <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{role === 'SOURCE' ? P.db.source : P.db.target}</p>
                  {c ? (
                    <>
                      <p className="mt-1 flex items-center gap-2 text-base font-semibold">
                        <EngineTag engine={c.engine} /> {c.label}
                      </p>
                      <dl className="mt-3 grid grid-cols-[8rem_1fr] gap-y-1">
                        <dt className="text-muted-foreground">{P.db.host}</dt>
                        <dd className="font-mono text-xs leading-5 break-all">
                          {c.host ?? t.common.none} / {c.database}
                        </dd>
                      </dl>
                    </>
                  ) : (
                    <p className="mt-2 text-muted-foreground">{P.db.notConfigured}</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="checks-heading" className="space-y-3">
        <h2 id="checks-heading" className="text-lg font-semibold">
          {P.tabCount(P.tabs.checks, project.checks.length)}
        </h2>
        <div className="relative overflow-x-auto rounded-md border bg-surface">
          <table className="w-full text-sm">
            <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-semibold">{t.report.col.check}</th>
                <th scope="col" className="px-4 py-2.5 font-semibold">{P.keyColumns}</th>
                <th scope="col" className="px-4 py-2.5 font-semibold">{P.col.enabled}</th>
                <th scope="col" className="px-4 py-2.5 font-semibold">{P.col.lastResult}</th>
              </tr>
            </thead>
            <tbody>
              {project.checks.map((c) => (
                <tr key={c.id} className="border-t align-top">
                  <th scope="row" className="px-4 py-3 text-left font-normal">
                    <span className="font-mono text-sm">{c.name}</span>
                    {c.description ? <p className="text-xs text-muted-foreground">{c.description}</p> : null}
                  </th>
                  <td className="px-4 py-3">{c.keyColumns.length ? c.keyColumns.join(', ') : t.common.none}</td>
                  <td className="px-4 py-3">{c.disabled ? P.col.off : P.col.on}</td>
                  <td className="px-4 py-3">{c.lastStatus ? <StatusBadge status={c.lastStatus} /> : <span className="text-muted-foreground">{t.common.none}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {rules ? <section className="space-y-3">{rules}</section> : null}

      {runs ? (
        <section aria-labelledby="runs-heading" className="space-y-3">
          <h2 id="runs-heading" className="text-lg font-semibold">
            {P.tabs.runs}
          </h2>
          <RunsTable basePath={projectPath} runs={runs.runs} timezone={project.timezone} />
          <Pager page={runs.page} pageSize={runs.pageSize} total={runs.total} href={(p) => `${projectPath}?page=${p}`} />
        </section>
      ) : null}
    </section>
  );
}
