import Link from 'next/link';
import { EngineTag } from '@/components/EngineTag';
import { Pager, RunsTable } from '@/components/RunsTable';
import { StatusBadge } from '@/components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateTime } from '@/lib/format';
import type { listRuns, readerProjectView } from '@/lib/repos/projects';

type View = ReturnType<typeof readerProjectView>;

/**
 * Report Reader project overview (P2 §1.3 note, C8): checks list and connection summary
 * (label, engine, host, database), runs history. No SQL, no edit, test or run controls.
 */
export function ReadOnlyProject({
  project,
  runs,
  projectPath,
  buSlug,
}: {
  project: View;
  runs: Awaited<ReturnType<typeof listRuns>> | null;
  projectPath: string;
  buSlug: string;
}) {
  return (
    <section className="space-y-8">
      <nav className="text-sm text-muted-foreground">
        <Link href={`/bu/${buSlug}/projects`} className="underline-offset-4 hover:underline">
          Projects
        </Link>{' '}
        / {project.name}
      </nav>
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{project.name}</h1>
        {project.description ? <p className="text-sm text-muted-foreground">{project.description}</p> : null}
        <p className="text-sm">
          Schedule: {project.enabled ? project.scheduleSummary : 'Paused'}
          {project.enabled && project.nextRuns[0] ? ` · next run ${formatDateTime(project.nextRuns[0], project.timezone)}` : ''}
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Databases</h2>
        <div className="grid gap-4 md:grid-cols-2">
          {(['SOURCE', 'TARGET'] as const).map((role) => {
            const c = project.connections[role];
            return (
              <div key={role} className="rounded-lg border p-4 text-sm">
                <p className="text-xs font-medium uppercase text-muted-foreground">{role === 'SOURCE' ? 'Source' : 'Target'}</p>
                {c ? (
                  <dl className="mt-2 grid grid-cols-[6rem_1fr] gap-y-1">
                    <dt className="text-muted-foreground">Label</dt>
                    <dd>{c.label}</dd>
                    <dt className="text-muted-foreground">Engine</dt>
                    <dd>
                      <EngineTag engine={c.engine} />
                    </dd>
                    <dt className="text-muted-foreground">Host</dt>
                    <dd className="break-all">{c.host ?? '—'}</dd>
                    <dt className="text-muted-foreground">Database</dt>
                    <dd className="break-all">{c.database}</dd>
                  </dl>
                ) : (
                  <p className="mt-2 text-muted-foreground">Not configured</p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Checks ({project.checks.length})</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Check</TableHead>
              <TableHead>Key columns</TableHead>
              <TableHead>Enabled</TableHead>
              <TableHead>Last result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {project.checks.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  <span className="font-mono text-sm">{c.name}</span>
                  {c.description ? <p className="text-xs text-muted-foreground">{c.description}</p> : null}
                </TableCell>
                <TableCell className="text-sm">{c.keyColumns.length ? c.keyColumns.join(', ') : '—'}</TableCell>
                <TableCell className="text-sm">{c.disabled ? 'Disabled' : 'Enabled'}</TableCell>
                <TableCell>{c.lastStatus ? <StatusBadge status={c.lastStatus} /> : <span className="text-sm text-muted-foreground">—</span>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      {runs ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Runs</h2>
          <RunsTable basePath={projectPath} runs={runs.runs} timezone={project.timezone} />
          <Pager page={runs.page} pageSize={runs.pageSize} total={runs.total} href={(p) => `${projectPath}?page=${p}`} />
        </section>
      ) : null}
    </section>
  );
}
