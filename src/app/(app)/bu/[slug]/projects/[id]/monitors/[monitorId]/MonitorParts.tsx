import 'server-only';
import { ArrowDown, ArrowRight, Check, Minus } from 'lucide-react';
import Link from 'next/link';
import { EngineTag } from '@/components/EngineTag';
import { connectionName } from '@/components/monitors/MonitorsBoard';
import { minutesText, scheduleText, windowText } from '@/components/monitors/monitor-text';
import { TierCounts } from '@/components/monitors/TierCounts';
import { formatWindow } from '@/components/report/windowText';
import { Pager } from '@/components/RunsTable';
import { StatusBadge } from '@/components/status';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { t } from '@/i18n/en';
import { formatDateTime, formatDuration } from '@/lib/format';
import type { monitorChecks, monitorRunsWithTiers, MonitorView } from '@/lib/repos/monitors';
import type { ScheduleConfig } from '@/lib/schedule';

const M = t.monitors;

/** §12.4 Runs tab: history with window, trigger, status, tier counts and duration. */
export function MonitorRuns({ data, runPath, pageHref, timezone }: { data: Awaited<ReturnType<typeof monitorRunsWithTiers>>; runPath: string; pageHref: (p: number) => string; timezone: string }) {
  if (!data.runs.length) return <p className="rounded-md border bg-surface p-6 text-sm text-muted-foreground">{M.runsEmpty}</p>;
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-md border bg-surface">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{M.col.started}</TableHead>
              <TableHead>{M.col.window}</TableHead>
              <TableHead>{M.col.trigger}</TableHead>
              <TableHead>{M.col.status}</TableHead>
              <TableHead>{M.col.tiers}</TableHead>
              <TableHead className="text-right">{M.col.duration}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.runs.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="whitespace-nowrap tabular-nums">
                  <Link href={`${runPath}/${r.id}`} className="font-medium text-brand hover:underline">
                    {formatDateTime(r.startedAt, timezone)}
                  </Link>
                </TableCell>
                <TableCell className="whitespace-nowrap text-sm">{r.windowStart && r.windowEnd ? formatWindow({ start: r.windowStart.toISOString(), end: r.windowEnd.toISOString() }, timezone) : <span className="text-muted-foreground">{M.noWindow}</span>}</TableCell>
                <TableCell className="text-sm">{M.triggers[r.trigger] ?? r.trigger}</TableCell>
                <TableCell>
                  <StatusBadge status={r.status} size="sm" />
                  {r.statusReason && r.status === 'RUNNING' ? <span className="block text-xs text-muted-foreground">{r.statusReason}</span> : null}
                </TableCell>
                <TableCell>{r.tiers ? <TierCounts counts={r.tiers} /> : null}</TableCell>
                <TableCell className="text-right tabular-nums">{formatDuration(r.durationMs)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pager page={data.page} pageSize={data.pageSize} total={data.total} href={pageHref} />
    </div>
  );
}

/** §12.4 Checks tab: the query set's checks and whether this monitor runs each. No SQL. */
export function MonitorChecks({ checks }: { checks: Awaited<ReturnType<typeof monitorChecks>> }) {
  const n = checks.filter((c) => c.selected).length;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{M.checksIntro(n, checks.length)}</p>
      <div className="overflow-x-auto rounded-md border bg-surface">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{M.col.check}</TableHead>
              <TableHead>{M.col.keys}</TableHead>
              <TableHead>{M.col.runs}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {checks.map((c) => (
              <TableRow key={c.name} className={c.selected ? undefined : 'text-muted-foreground'}>
                <TableCell>
                  <span className="font-mono text-xs">{c.name}</span>
                  {c.usesWindow ? <span className="ml-2 rounded-sm bg-surface-sunken px-1.5 text-xs text-muted-foreground">{M.usesWindow}</span> : null}
                  {c.description ? <span className="block text-xs text-muted-foreground">{c.description}</span> : null}
                </TableCell>
                <TableCell className="font-mono text-xs">{c.keyColumns.join(', ') || '—'}</TableCell>
                <TableCell className="text-sm">
                  <span className="inline-flex items-center gap-1">
                    {c.selected ? <Check className="size-4 text-status-pass" aria-hidden /> : <Minus className="size-4" aria-hidden />}
                    {c.selected ? M.selected : M.notSelected}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** §12.4 Settings tab (read-only). Freshness SQL only for people who may read query sets. */
export function MonitorSettings({ m, projectPath, showSql, actions }: { m: MonitorView; projectPath: string; showSql: boolean; actions: React.ReactNode }) {
  const S = M.settings;
  const f = m.freshnessConfig as { sourceSql?: string | null; targetSql?: string | null; retryEveryMinutes?: number; maxWaitMinutes?: number } | null;
  const row = (label: string, value: React.ReactNode) => (
    <div className="grid gap-1 py-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm">{value}</dd>
    </div>
  );
  return (
    <div className="space-y-4">
      <dl className="divide-y rounded-md border bg-surface px-4">
        {row(
          S.connections,
          <span className="flex flex-wrap items-center gap-1.5">
            <EngineTag engine={m.sourceConnection.engine} /> {connectionName(m.sourceConnection)}
            <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
            <span className="sr-only">{M.lineage.arrow}</span>
            <EngineTag engine={m.targetConnection.engine} /> {connectionName(m.targetConnection)}
          </span>,
        )}
        {row(S.querySet, `${m.querySet.name} · ${S.version(m.querySet.version)}`)}
        {row(
          S.ruleSet,
          m.ruleSet ? (
            <Link href={`${projectPath}/rule-sets/${m.ruleSet.id}`} className="text-brand hover:underline">
              {`${m.ruleSet.name} · ${S.version(m.ruleSet.version)}`}
            </Link>
          ) : (
            S.noRuleSet
          ),
        )}
        {row(S.schedule, `${scheduleText(m.scheduleConfig as ScheduleConfig | null, m.timezone)}${m.enabled ? '' : ` · ${M.paused}`}`)}
        {row(S.timezone, m.timezone)}
        {row(S.window, windowText(m) ?? M.noWindow)}
        {row(
          S.freshness,
          f && (f.sourceSql || f.targetSql) ? (
            <div className="space-y-2">
              <p>{S.freshnessRetry(minutesText(f.retryEveryMinutes ?? 15), minutesText(f.maxWaitMinutes ?? 120))}</p>
              {showSql && f.sourceSql ? (
                <div>
                  <p className="text-xs text-muted-foreground">{S.sourceSql}</p>
                  <pre className="overflow-x-auto rounded-sm bg-surface-sunken p-2 font-mono text-xs">{f.sourceSql}</pre>
                </div>
              ) : null}
              {showSql && f.targetSql ? (
                <div>
                  <p className="text-xs text-muted-foreground">{S.targetSql}</p>
                  <pre className="overflow-x-auto rounded-sm bg-surface-sunken p-2 font-mono text-xs">{f.targetSql}</pre>
                </div>
              ) : null}
            </div>
          ) : (
            S.noFreshness
          ),
        )}
        {row(S.keepMatchedKeys, m.keepMatchedKeys ? S.yes : S.no)}
      </dl>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

/** §12.4 Lineage: upstream → this monitor → downstream, as text with arrows (never colour only). */
export function MonitorLineage({ m, monitorsPath }: { m: MonitorView; monitorsPath: string }) {
  const L = M.lineage;
  const list = (items: { id: string; name: string; condition: string }[], label: string) => (
    <section aria-label={label} className="min-w-0 flex-1 rounded-md border bg-surface p-4">
      <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{label}</h3>
      {items.length ? (
        <ul className="space-y-1 text-sm">
          {items.map((x) => (
            <li key={x.id}>
              <Link href={`${monitorsPath}/${x.id}`} className="font-medium text-brand hover:underline">
                {x.name}
              </Link>{' '}
              <span className="text-muted-foreground">({L.conditions[x.condition] ?? x.condition})</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{L.none}</p>
      )}
    </section>
  );
  const arrow = (
    <div className="flex items-center justify-center text-muted-foreground">
      <ArrowRight className="hidden size-5 md:block" aria-hidden />
      <ArrowDown className="size-5 md:hidden" aria-hidden />
      <span className="sr-only">{L.arrow}</span>
    </div>
  );
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{L.intro}</p>
      <div className="flex flex-col gap-3 md:flex-row md:items-stretch">
        {list(m.upstream.map((u) => ({ id: u.upstream.id, name: u.upstream.name, condition: u.condition })), L.upstream)}
        {arrow}
        <section aria-label={L.thisMonitor} className="flex flex-1 flex-col justify-center rounded-md border-2 border-brand bg-brand-tint p-4">
          <h3 className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{L.thisMonitor}</h3>
          <p className="font-semibold">{m.name}</p>
        </section>
        {arrow}
        {list(m.downstream.map((d) => ({ id: d.downstream.id, name: d.downstream.name, condition: d.condition })), L.downstream)}
      </div>
    </div>
  );
}
