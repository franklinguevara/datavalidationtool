import Link from 'next/link';
import { StatusBadge } from '@/components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatCount, formatDateTime, formatDuration } from '@/lib/format';
import type { RunListItem } from '@/lib/projects/service';

export function RunsTable({ projectId, runs, timezone }: { projectId: string; runs: RunListItem[]; timezone: string }) {
  if (!runs.length) return <p className="text-sm text-muted-foreground">No runs yet. Use Run now, or wait for the schedule.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Started</TableHead>
          <TableHead>Trigger</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Duration</TableHead>
          <TableHead className="text-right">Passed</TableHead>
          <TableHead className="text-right">Failed</TableHead>
          <TableHead className="text-right">Errored</TableHead>
          <TableHead className="text-right">Defects</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((r) => (
          <TableRow key={r.id}>
            <TableCell className="text-sm whitespace-nowrap">{formatDateTime(r.startedAt, timezone)}</TableCell>
            <TableCell className="text-xs">{r.trigger === 'MANUAL' ? 'Manual' : 'Scheduled'}</TableCell>
            <TableCell>
              <StatusBadge status={r.status} />
              {r.statusReason && <p className="mt-0.5 max-w-xs truncate text-xs text-muted-foreground" title={r.statusReason}>{r.statusReason}</p>}
            </TableCell>
            <TableCell className="text-sm">{r.status === 'RUNNING' ? 'In progress' : formatDuration(r.durationMs)}</TableCell>
            <TableCell className="text-right text-sm">{formatCount(r.checksPassed)}</TableCell>
            <TableCell className="text-right text-sm">{formatCount(r.checksFailed)}</TableCell>
            <TableCell className="text-right text-sm">{formatCount(r.checksErrored)}</TableCell>
            <TableCell className="text-right text-sm">{formatCount(r.defectsTotal)}</TableCell>
            <TableCell>
              {r.status !== 'SKIPPED' && (
                <Link href={`/projects/${projectId}/runs/${r.id}`} className="text-sm underline underline-offset-4">
                  Report
                </Link>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Previous/next links that keep the other query params. */
export function Pager({ page, pageSize, total, href }: { page: number; pageSize: number; total: number; href: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pagination" className="flex items-center gap-3 text-sm">
      {page > 1 ? <Link href={href(page - 1)} className="underline">← Previous</Link> : <span className="text-muted-foreground">← Previous</span>}
      <span>
        Page {page} of {pages}
      </span>
      {page < pages ? <Link href={href(page + 1)} className="underline">Next →</Link> : <span className="text-muted-foreground">Next →</span>}
    </nav>
  );
}
