import Link from 'next/link';
import { EnabledToggle } from '@/components/EnabledToggle';
import { EngineTag } from '@/components/EngineTag';
import { StatusBadge } from '@/components/StatusBadge';
import { buttonVariants } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateTime } from '@/lib/format';
import { listProjects } from '@/lib/projects/service';

export const dynamic = 'force-dynamic';

export default async function ProjectsPage() {
  const projects = await listProjects();
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Projects</h1>
        {projects.length > 0 && (
          <Link href="/projects/new" className={buttonVariants()}>
            New project
          </Link>
        )}
      </div>

      {projects.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <h2 className="text-lg font-medium">No projects yet</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
            A project pairs a source and a target database with a queries file. DVT runs each check on both sides, compares the
            results and reports every mismatch.
          </p>
          <Link href="/projects/new" className={buttonVariants({ className: 'mt-4' })}>
            New project
          </Link>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Source → Target</TableHead>
              <TableHead>Schedule</TableHead>
              <TableHead>Next run</TableHead>
              <TableHead>Last run</TableHead>
              <TableHead>Enabled</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {projects.map((p) => (
              <TableRow key={p.id}>
                <TableCell>
                  <Link href={`/projects/${p.id}`} className="font-medium underline-offset-4 hover:underline">
                    {p.name}
                  </Link>
                  {p.description && <p className="max-w-xs truncate text-xs text-muted-foreground">{p.description}</p>}
                </TableCell>
                <TableCell>
                  <span className="inline-flex items-center gap-1.5 text-sm">
                    {p.source && <EngineTag engine={p.source.engine} />} {p.source?.label ?? '—'}
                    <span aria-label="to">→</span>
                    {p.target && <EngineTag engine={p.target.engine} />} {p.target?.label ?? '—'}
                  </span>
                </TableCell>
                <TableCell className="text-sm">{p.scheduleSummary}</TableCell>
                <TableCell className="text-sm">
                  {p.enabled ? (p.nextRun ? formatDateTime(p.nextRun, p.timezone) : '—') : 'Paused'}
                </TableCell>
                <TableCell>
                  {p.lastRun ? (
                    <Link href={`/projects/${p.id}/runs/${p.lastRun.id}`} className="inline-flex items-center gap-2 text-sm">
                      <StatusBadge status={p.lastRun.status} />
                      <span className="text-muted-foreground">{formatDateTime(p.lastRun.startedAt, p.timezone)}</span>
                    </Link>
                  ) : (
                    <span className="text-sm text-muted-foreground">Never run</span>
                  )}
                </TableCell>
                <TableCell>
                  <EnabledToggle projectId={p.id} enabled={p.enabled} label={`Enable ${p.name}`} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
