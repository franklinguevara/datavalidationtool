import Link from 'next/link';
import { NativeSelect } from '@/components/NativeSelect';
import { Pager } from '@/components/RunsTable';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateTime } from '@/lib/format';
import type { AuditRow } from '@/lib/repos/audit-log';
import type { AuditQuery } from '@/lib/validation/audit';

/**
 * Audit log table with filters (P2 §6 UI): date range, actor, action, target type, severity;
 * 50 per page; CSV export of the filtered events (the export is audited).
 */
export function AuditLogView({
  basePath,
  buSlug,
  query,
  data,
  options,
  canExport,
  timezone,
  showBu,
}: {
  basePath: string;
  buSlug: string | null;
  query: AuditQuery;
  data: { events: AuditRow[]; total: number; page: number; pageSize: number };
  options: { actions: string[]; targetTypes: string[] };
  canExport: boolean;
  timezone: string;
  showBu: boolean;
}) {
  const params = (extra: Record<string, string>) => {
    const u = new URLSearchParams();
    for (const k of ['from', 'to', 'actor', 'action', 'targetType', 'severity'] as const) {
      const v = query[k];
      if (v) u.set(k, v);
    }
    for (const [k, v] of Object.entries(extra)) u.set(k, v);
    return u;
  };
  const exportParams = params(buSlug ? { bu: buSlug } : {});
  return (
    <section className="space-y-4">
      <form method="get" action={basePath} className="grid grid-cols-2 gap-3 rounded-lg border p-4 md:grid-cols-4 lg:grid-cols-7" aria-label="Filter audit events">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">From</span>
          <Input type="date" name="from" defaultValue={query.from} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">To</span>
          <Input type="date" name="to" defaultValue={query.to} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Actor</span>
          <Input name="actor" placeholder="Name or email" defaultValue={query.actor} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Action</span>
          <NativeSelect name="action" defaultValue={query.action ?? ''}>
            <option value="">Any</option>
            {options.actions.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </NativeSelect>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Target type</span>
          <NativeSelect name="targetType" defaultValue={query.targetType ?? ''}>
            <option value="">Any</option>
            {options.targetTypes.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </NativeSelect>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Severity</span>
          <NativeSelect name="severity" defaultValue={query.severity ?? ''}>
            <option value="">Any</option>
            <option value="INFO">Info</option>
            <option value="HIGH">High</option>
          </NativeSelect>
        </label>
        <div className="flex items-end gap-2">
          <Button type="submit">Filter</Button>
          <Link href={basePath} className={buttonVariants({ variant: 'ghost' })}>
            Clear
          </Link>
        </div>
      </form>

      <div className="flex items-center justify-between text-sm">
        <p className="text-muted-foreground">
          {data.total} event{data.total === 1 ? '' : 's'}
        </p>
        {canExport ? (
          <a href={`/api/audit/export.csv?${exportParams}`} className={buttonVariants({ variant: 'outline' })} download>
            Export CSV
          </a>
        ) : null}
      </div>

      {data.events.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">No audit events match these filters.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Actor</TableHead>
              {showBu ? <TableHead>Business unit</TableHead> : null}
              <TableHead>Target</TableHead>
              <TableHead>Details</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.events.map((e) => (
              <TableRow key={e.id} className="align-top">
                <TableCell className="whitespace-nowrap text-sm">{formatDateTime(e.occurredAt, timezone)}</TableCell>
                <TableCell className="text-sm">
                  <span className="font-mono">{e.action}</span>
                  {e.severity === 'HIGH' ? (
                    <Badge variant="destructive" className="ml-2">
                      High
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell className="max-w-56 text-sm">
                  {e.actorType === 'SYSTEM' ? <span className="text-muted-foreground">System</span> : <span className="break-words">{e.actorLabel}</span>}
                  {e.ip ? <p className="text-xs text-muted-foreground">{e.ip}</p> : null}
                </TableCell>
                {showBu ? <TableCell className="text-sm">{e.buName ?? (e.buId ? 'Deleted BU' : '—')}</TableCell> : null}
                <TableCell className="max-w-64 text-sm">
                  {e.targetType ? <span className="text-muted-foreground">{e.targetType}: </span> : null}
                  <span className="break-words">{e.targetLabel ?? e.targetId ?? '—'}</span>
                </TableCell>
                <TableCell className="max-w-md text-xs">
                  {e.details ? (
                    <details>
                      <summary className="cursor-pointer text-muted-foreground">Show</summary>
                      <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2">{JSON.stringify(e.details, null, 2)}</pre>
                    </details>
                  ) : (
                    '—'
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Pager page={data.page} pageSize={data.pageSize} total={data.total} href={(p) => `${basePath}?${params({ page: String(p) })}`} />
    </section>
  );
}
