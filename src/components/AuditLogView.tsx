import { Download, Filter, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { t } from '@/i18n/en';
import { NativeSelect } from '@/components/NativeSelect';
import { Pager } from '@/components/RunsTable';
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
  const A = t.audit;
  return (
    <section className="space-y-4">
      <form method="get" action={basePath} className="grid grid-cols-2 gap-3 rounded-md border bg-surface p-4 md:grid-cols-4 xl:grid-cols-7" aria-label={A.filters}>
        <FilterField label={A.from}>
          <Input type="date" name="from" defaultValue={query.from} />
        </FilterField>
        <FilterField label={A.to}>
          <Input type="date" name="to" defaultValue={query.to} />
        </FilterField>
        <FilterField label={A.actor}>
          <Input name="actor" placeholder={A.actorPlaceholder} defaultValue={query.actor} />
        </FilterField>
        <FilterField label={A.action}>
          <NativeSelect name="action" defaultValue={query.action ?? ''}>
            <option value="">{A.any}</option>
            {options.actions.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </NativeSelect>
        </FilterField>
        <FilterField label={A.targetType}>
          <NativeSelect name="targetType" defaultValue={query.targetType ?? ''}>
            <option value="">{A.any}</option>
            {options.targetTypes.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </NativeSelect>
        </FilterField>
        <FilterField label={A.severity}>
          <NativeSelect name="severity" defaultValue={query.severity ?? ''}>
            <option value="">{A.any}</option>
            <option value="INFO">{A.info}</option>
            <option value="HIGH">{A.high}</option>
          </NativeSelect>
        </FilterField>
        <div className="col-span-2 flex items-end gap-2 md:col-span-1">
          <Button type="submit">
            <Filter aria-hidden />
            {A.apply}
          </Button>
          <Link href={basePath} className={buttonVariants({ variant: 'ghost' })}>
            {A.clear}
          </Link>
        </div>
      </form>

      <div className="flex items-center justify-between text-sm">
        <p className="text-muted-foreground" aria-live="polite">
          {A.count(data.total)}
        </p>
        {canExport ? (
          <a href={`/api/audit/export.csv?${exportParams}`} className={buttonVariants({ variant: 'outline' })} download>
            <Download aria-hidden />
            {A.export}
          </a>
        ) : null}
      </div>

      {data.events.length === 0 ? (
        <p className="rounded-md border border-dashed bg-surface p-10 text-center text-sm text-muted-foreground">{A.empty}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{A.col.when}</TableHead>
              <TableHead>{A.col.action}</TableHead>
              <TableHead>{A.col.actor}</TableHead>
              {showBu ? <TableHead>{A.col.bu}</TableHead> : null}
              <TableHead>{A.col.target}</TableHead>
              <TableHead>{A.col.details}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.events.map((e) => (
              <TableRow key={e.id} className="align-top">
                <TableCell className="whitespace-nowrap tabular-nums">{formatDateTime(e.occurredAt, timezone)}</TableCell>
                <TableCell>
                  <span className="font-mono text-xs">{e.action}</span>
                  {e.severity === 'HIGH' ? (
                    <span className="mt-1 flex w-fit items-center gap-1 rounded-sm bg-status-fail-bg px-1.5 py-0.5 text-xs font-medium text-status-fail">
                      <ShieldAlert className="size-3.5" aria-hidden />
                      {A.highSeverity}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="max-w-56">
                  {e.actorType === 'SYSTEM' ? <span className="text-muted-foreground">{A.system}</span> : <span className="break-words">{e.actorLabel}</span>}
                  {e.ip ? <p className="font-mono text-xs text-muted-foreground">{e.ip}</p> : null}
                </TableCell>
                {showBu ? <TableCell>{e.buName ?? (e.buId ? A.deletedBu : t.common.none)}</TableCell> : null}
                <TableCell className="max-w-64">
                  {e.targetType ? <span className="text-muted-foreground">{e.targetType}: </span> : null}
                  <span className="break-words">{e.targetLabel ?? e.targetId ?? t.common.none}</span>
                </TableCell>
                <TableCell className="max-w-md text-xs">
                  {e.details ? (
                    <details>
                      <summary className="cursor-pointer font-medium text-brand">{A.showDetails}</summary>
                      <pre className="mt-1 max-h-64 overflow-auto rounded-sm bg-surface-sunken p-2 font-mono break-all whitespace-pre-wrap">{JSON.stringify(e.details, null, 2)}</pre>
                    </details>
                  ) : (
                    t.common.none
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

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="space-y-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {children}
    </label>
  );
}
