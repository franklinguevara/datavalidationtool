'use client';

import { AlertTriangle, Loader2, Search, Workflow, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { EmptyState } from '@/components/states/EmptyState';
import { TierBadge } from '@/components/status';
import { tierMeta } from '@/components/status/tierMeta';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';
import type { FunnelStage, StateCounts, TrendDay } from '@/lib/flows/board';
import { FLOW_STATUSES, FLOW_TIERS, STAGE_STATES } from '@/lib/validation/flow';
import { flowStatusMeta, humanMinutes } from './flowMeta';
import { FlowStatusBadge } from './FlowStatusBadge';

const B = t.flows.board;

interface Row {
  id: string;
  flowKey: string;
  sourceId: string | null;
  targetId: string | null;
  attributes: Record<string, string | number | boolean | null>;
  startedAt: string;
  closedAt: string | null;
  status: string;
  tier: string;
  firstProblem: { stageLabel: string | null; system: 'source' | 'target' | null; rule: string | null; tier: string; detail: string } | null;
  owner: { id: string; name: string } | null;
  dueAt: string | null;
  overdue: boolean;
}
interface Board {
  flows: { name: string; label: string }[];
  flow: {
    name: string;
    label: string;
    systems: { source: string; target: string };
    attributes: string[];
    stages: { id: string; label: string; side: string }[];
    rules: string[];
    monitors: { id: string; name: string }[];
  } | null;
  kpis?: { open: number; healthy: number; delayed: number; diverged: number; broken: number; completed24h: number; overdueTriage: number };
  funnel?: { stages: FunnelStage[]; asOf: string | null };
  trend?: TrendDay[];
  list?: { total: number; page: number; pageSize: number; rows: Row[] };
}

type Filters = Record<string, string>;
const EMPTY: Filters = {};

/**
 * Flow board (FH §7): KPI strip, per-stage funnel (system of record vs parallel system), work list with
 * filters and search, 30-day trend. Read-only for everyone who may see it (`flow:read`); the order
 * page holds the detail. Filters live in component state and are sent to `GET /api/projects/:id/flow-board`.
 */
export function FlowBoard({ projectId, projectPath, timezone }: { projectId: string; projectPath: string; timezone: string }) {
  const id = useId();
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [page, setPage] = useState(1);
  const [board, setBoard] = useState<Board | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const query = useMemo(() => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v) sp.set(k, v);
    if (page > 1) sp.set('page', String(page));
    return sp.toString();
  }, [filters, page]);

  useEffect(() => {
    const ctl = new AbortController();
    api<Board>(`/api/projects/${projectId}/flow-board${query ? `?${query}` : ''}`, { signal: ctl.signal })
      .then((b) => {
        setBoard(b);
        setError(null);
        setNow(new Date());
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!ctl.signal.aborted) setLoadedQuery(query);
      });
    return () => ctl.abort();
  }, [projectId, query]);
  const loading = loadedQuery !== query;

  const apply = useCallback((next: Filters) => {
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v));
    setFilters(clean);
    setDraft(clean);
    setPage(1);
  }, []);
  const set = (k: string, v: string) => apply({ ...filters, [k]: v });

  if (!board && loading) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {t.common.loading}
      </p>
    );
  }
  if (error && !board) {
    return (
      <p role="alert" className="flex items-center gap-2 text-sm font-medium text-status-fail">
        <AlertTriangle className="size-4" aria-hidden />
        {error}
      </p>
    );
  }
  if (!board?.flow) {
    return (
      <EmptyState Icon={Workflow} title={B.noFlows}>
        {B.noFlowsBody}
      </EmptyState>
    );
  }
  const flow = board.flow;
  const sys = flow.systems;
  const systemName = (s: string | null) => (s === 'source' ? sys.source : s === 'target' ? sys.target : '');
  const stageLabel = (sid: string) => flow.stages.find((s) => s.id === sid)?.label ?? sid;
  const activeChips = Object.entries(filters).filter(([k]) => k !== 'flow' && k !== 'view');

  return (
    <div className="space-y-6" aria-busy={loading}>
      <h2 className="sr-only">{B.title}</h2>
      {board.flows.length > 1 ? (
        <Field label={B.flow} id={`${id}-flow`} className="max-w-xs">
          <NativeSelect id={`${id}-flow`} value={filters.flow ?? flow.name} onChange={(e) => apply({ flow: e.target.value })}>
            {board.flows.map((f) => (
              <option key={f.name} value={f.name}>
                {f.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : null}

      {board.kpis ? (
        <KpiStrip
          kpis={board.kpis}
          onStatus={(s) => apply({ ...(filters.flow ? { flow: filters.flow } : {}), status: s })}
          onOverdue={() => apply({ ...(filters.flow ? { flow: filters.flow } : {}), view: 'all', triage: 'overdue' })}
        />
      ) : null}

      {flow.monitors.length === 0 || !board.funnel?.asOf ? <p className="rounded-md border bg-surface p-3 text-sm text-muted-foreground">{B.noRuns}</p> : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {board.funnel ? (
          <Funnel
            stages={board.funnel.stages}
            systems={sys}
            asOf={board.funnel.asOf ? formatDateTime(board.funnel.asOf, timezone) : null}
            onPick={(stage, system, state) => apply({ ...(filters.flow ? { flow: filters.flow } : {}), view: 'all', stage, system, state })}
          />
        ) : null}
        {board.trend ? <Trend days={board.trend} /> : null}
      </div>

      <section aria-labelledby={`${id}-list`} className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id={`${id}-list`} className="text-lg font-semibold">
            {B.workList}
          </h3>
          {board.list ? (
            <p className="text-sm text-muted-foreground" role="status">
              {B.filtered(board.list.total)}
            </p>
          ) : null}
        </div>
        <form
          className="grid items-end gap-3 rounded-md border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            apply(draft);
          }}
        >
          <Field label={B.search} id={`${id}-q`} hint={B.searchHint} className="sm:col-span-2">
            <Input id={`${id}-q`} type="search" value={draft.q ?? ''} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
          </Field>
          <Select label={B.view} id={`${id}-view`} value={draft.view ?? 'open'} onChange={(v) => setDraft({ ...draft, view: v === 'open' ? '' : v })} options={Object.entries(B.views)} />
          <Select label={B.status} id={`${id}-status`} value={draft.status ?? ''} onChange={(v) => setDraft({ ...draft, status: v })} options={FLOW_STATUSES.map((s) => [s, t.flows.status[s].label])} any />
          <Select label={B.tier} id={`${id}-tier`} value={draft.tier ?? ''} onChange={(v) => setDraft({ ...draft, tier: v })} options={FLOW_TIERS.map((s) => [s, tierMeta(s).label])} any />
          <Select label={B.stage} id={`${id}-stage`} value={draft.stage ?? ''} onChange={(v) => setDraft({ ...draft, stage: v, ...(v ? {} : { system: '', state: '' }) })} options={flow.stages.map((s) => [s.id, s.label])} any />
          {draft.stage ? (
            <>
              <Select label={B.system} id={`${id}-system`} value={draft.system ?? ''} onChange={(v) => setDraft({ ...draft, system: v })} options={[['source', sys.source], ['target', sys.target]]} any />
              <Select label={B.state} id={`${id}-state`} value={draft.state ?? ''} onChange={(v) => setDraft({ ...draft, state: v })} options={STAGE_STATES.map((s) => [s, t.flows.state[s]])} any />
            </>
          ) : null}
          {flow.rules.length ? <Select label={B.rule} id={`${id}-rule`} value={draft.rule ?? ''} onChange={(v) => setDraft({ ...draft, rule: v })} options={flow.rules.map((r) => [r, r])} any /> : null}
          {flow.attributes.map((a) => (
            <Field key={a} label={a} id={`${id}-attr-${a}`}>
              <Input id={`${id}-attr-${a}`} value={draft[`attr.${a}`] ?? ''} onChange={(e) => setDraft({ ...draft, [`attr.${a}`]: e.target.value })} />
            </Field>
          ))}
          <Field label={B.from} id={`${id}-from`}>
            <Input id={`${id}-from`} type="date" value={draft.from ?? ''} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          </Field>
          <Field label={B.to} id={`${id}-to`}>
            <Input id={`${id}-to`} type="date" value={draft.to ?? ''} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </Field>
          <div className="flex gap-2">
            <Button type="submit">
              <Search aria-hidden />
              {B.apply}
            </Button>
            {Object.keys(filters).some((k) => k !== 'flow') ? (
              <Button type="button" variant="outline" onClick={() => apply(filters.flow ? { flow: filters.flow } : {})}>
                {B.clear}
              </Button>
            ) : null}
          </div>
        </form>
        {activeChips.length ? (
          <ul className="flex flex-wrap gap-2" aria-label={B.workList}>
            {activeChips.map(([k, v]) => {
              const text = chipText(k, v, stageLabel, systemName);
              return (
                <li key={k}>
                  <button
                    type="button"
                    onClick={() => set(k, '')}
                    className="inline-flex items-center gap-1 rounded-full border bg-surface px-2.5 py-0.5 text-xs hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-brand"
                    aria-label={B.removeFilter(text)}
                  >
                    {text}
                    <X className="size-3" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {board.list ? <WorkList rows={board.list.rows} sys={sys} attributes={flow.attributes} projectPath={projectPath} timezone={timezone} now={now} filtered={activeChips.length > 0 || Boolean(filters.view)} /> : null}
        {board.list && board.list.total > board.list.pageSize ? (
          <nav aria-label={t.pager.label} className="flex items-center gap-3 text-sm">
            <Button variant="outline" size="sm" disabled={board.list.page <= 1} onClick={() => setPage(board.list!.page - 1)}>
              {t.pager.previous}
            </Button>
            <span className="tabular-nums">{t.pager.page(board.list.page, Math.ceil(board.list.total / board.list.pageSize))}</span>
            <Button variant="outline" size="sm" disabled={board.list.page * board.list.pageSize >= board.list.total} onClick={() => setPage(board.list!.page + 1)}>
              {t.pager.next}
            </Button>
          </nav>
        ) : null}
      </section>
    </div>
  );
}

function chipText(k: string, v: string, stageLabel: (s: string) => string, systemName: (s: string) => string): string {
  if (k === 'status') return t.flows.status[v as keyof typeof t.flows.status]?.label ?? v;
  if (k === 'tier') return tierMeta(v).label;
  if (k === 'stage') return `${B.stage}: ${stageLabel(v)}`;
  if (k === 'system') return `${B.system}: ${systemName(v)}`;
  if (k === 'state') return `${B.state}: ${t.flows.state[v as keyof typeof t.flows.state] ?? v}`;
  if (k === 'rule') return `${B.rule}: ${v}`;
  if (k === 'q') return `“${v}”`;
  if (k === 'from') return `${B.from} ${v}`;
  if (k === 'to') return `${B.to} ${v}`;
  if (k.startsWith('attr.')) return `${k.slice(5)}: ${v}`;
  if (k === 'triage') return `${t.flows.triage.heading}: ${t.flows.triage.views[v as keyof typeof t.flows.triage.views] ?? v}`;
  return `${k}: ${v}`;
}

function Select({ label, id, value, onChange, options, any }: { label: string; id: string; value: string; onChange: (v: string) => void; options: readonly (readonly [string, string])[]; any?: boolean }) {
  return (
    <Field label={label} id={id}>
      <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {any ? <option value="">{B.any}</option> : null}
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

function KpiStrip({ kpis, onStatus, onOverdue }: { kpis: NonNullable<Board['kpis']>; onStatus: (s: string) => void; onOverdue: () => void }) {
  const items: { label: string; value: number; status?: string; warn?: boolean; onClick?: () => void }[] = [
    { label: B.open, value: kpis.open },
    { label: t.flows.status.HEALTHY.label, value: kpis.healthy, status: 'HEALTHY' },
    { label: t.flows.status.DELAYED.label, value: kpis.delayed, status: 'DELAYED' },
    { label: t.flows.status.DIVERGED.label, value: kpis.diverged, status: 'DIVERGED' },
    { label: t.flows.status.BROKEN.label, value: kpis.broken, status: 'BROKEN' },
    { label: B.completed24h, value: kpis.completed24h },
    { label: B.overdueTriage, value: kpis.overdueTriage, warn: kpis.overdueTriage > 0, onClick: onOverdue },
  ];
  return (
    <section aria-label={B.kpis}>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7 [&>li]:h-full">
        {items.map((k) => {
          const m = k.status ? flowStatusMeta(k.status) : null;
          const body = (
            <>
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                {m ? <m.Icon className={`size-3.5 ${m.text}`} aria-hidden /> : null}
                {k.warn ? <AlertTriangle className="size-3.5 text-status-fail" aria-hidden /> : null}
                {k.label}
              </span>
              <span className="block text-2xl font-semibold tabular-nums">{k.value.toLocaleString('en-US')}</span>
            </>
          );
          return (
            <li key={k.label}>
              {(k.status || k.onClick) && k.value > 0 ? (
                <button
                  type="button"
                  onClick={() => (k.onClick ? k.onClick() : onStatus(k.status!))}
                  className={`block h-full w-full rounded-md border bg-surface p-3 text-left hover:border-brand focus-visible:outline-2 focus-visible:outline-brand ${k.warn ? 'border-status-fail/50' : ''}`}
                >
                  {body}
                </button>
              ) : (
                <div className={`h-full rounded-md border bg-surface p-3 ${k.warn ? 'border-status-fail/50' : ''}`}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Funnel (FH §7): per stage, one bar per system, segments Done (solid pass colour), Pending (outline) and
 * Missing (fail colour with a 45° hatch). Text counts sit beside each bar, so colour is never the only
 * signal (red/green is weak for deuteranopia). Each segment is a button that lists those orders.
 */
function Funnel({ stages, systems, asOf, onPick }: { stages: FunnelStage[]; systems: { source: string; target: string }; asOf: string | null; onPick: (stage: string, system: string, state: string) => void }) {
  const id = useId();
  const max = Math.max(1, ...stages.flatMap((s) => [s.source, s.target].filter((c): c is StateCounts => Boolean(c)).map((c) => c.done + c.pending + c.missing)));
  return (
    <section aria-labelledby={`${id}-h`} className="space-y-3 rounded-md border bg-surface p-4">
      <div>
        <h3 id={`${id}-h`} className="font-semibold">
          {B.funnel}
        </h3>
        <p className="text-sm text-muted-foreground">{B.funnelIntro(systems.source, systems.target, asOf)}</p>
      </div>
      <Legend />
      {stages.length === 0 ? (
        <p className="text-sm text-muted-foreground">{B.funnelEmpty}</p>
      ) : (
        <ol className="space-y-4">
          {stages.map((s) => (
            <li key={s.stageId} className="space-y-1">
              <p className="text-sm font-medium">{s.label}</p>
              {(['source', 'target'] as const).map((system) => (
                <FunnelBar key={system} counts={s[system]} system={systems[system]} stage={s.label} max={max} onPick={(state) => onPick(s.stageId, system, state)} />
              ))}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap gap-4 text-xs text-muted-foreground">
      <li className="flex items-center gap-1.5">
        <span className="inline-block h-3 w-4 rounded-sm bg-status-pass" aria-hidden />
        {t.flows.state.DONE}
      </li>
      <li className="flex items-center gap-1.5">
        <span className="inline-block h-3 w-4 rounded-sm border-2 border-status-skipped" aria-hidden />
        {t.flows.state.PENDING}
      </li>
      <li className="flex items-center gap-1.5">
        <span className="hatch-missing inline-block h-3 w-4 rounded-sm" aria-hidden />
        {t.flows.state.MISSING}
      </li>
    </ul>
  );
}

function FunnelBar({ counts, system, stage, max, onPick }: { counts: StateCounts | null; system: string; stage: string; max: number; onPick: (state: string) => void }) {
  if (!counts) {
    return (
      <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2 text-xs">
        <span className="truncate text-muted-foreground">{system}</span>
        <span className="text-muted-foreground italic">{B.notTracked}</span>
      </div>
    );
  }
  const segs = [
    { state: 'DONE', n: counts.done, cls: 'bg-status-pass' },
    { state: 'PENDING', n: counts.pending, cls: 'border-2 border-status-skipped bg-surface' },
    { state: 'MISSING', n: counts.missing, cls: 'hatch-missing' },
  ] as const;
  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2 text-xs">
      <span className="truncate text-muted-foreground">{system}</span>
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex h-5 min-w-0 flex-1 items-stretch gap-0.5" style={{ maxWidth: '100%' }}>
          {segs.map((g) =>
            g.n > 0 ? (
              <button
                key={g.state}
                type="button"
                onClick={() => onPick(g.state)}
                title={`${t.flows.state[g.state]}: ${g.n}`}
                aria-label={B.barLabel(system, stage, t.flows.state[g.state], g.n)}
                className={`h-full min-w-1.5 rounded-sm hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand ${g.cls}`}
                style={{ width: `${(g.n / max) * 100}%` }}
              />
            ) : null,
          )}
        </div>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          <span className="font-medium text-foreground">{counts.done}</span>
          {counts.pending ? ` · ${counts.pending} ${t.flows.state.PENDING.toLowerCase()}` : ''}
          {counts.missing ? <span className="font-medium text-status-fail">{` · ${counts.missing} ${t.flows.state.MISSING.toLowerCase()}`}</span> : null}
        </span>
      </div>
    </div>
  );
}

/**
 * 30-day trend (FH §7) as small multiples: one row of daily columns per status, each in that status's
 * colour and named by icon + label, so no colour has to be told apart from another. A table view has the numbers.
 */
function Trend({ days }: { days: TrendDay[] }) {
  const id = useId();
  const statuses = ['BROKEN', 'DIVERGED', 'DELAYED', 'HEALTHY', 'COMPLETED', 'CANCELLED'] as const;
  const max = Math.max(1, ...days.flatMap((d) => statuses.map((s) => d.counts[s])));
  return (
    <section aria-labelledby={`${id}-h`} className="space-y-3 rounded-md border bg-surface p-4">
      <div>
        <h3 id={`${id}-h`} className="font-semibold">
          {B.trend}
        </h3>
        <p className="text-sm text-muted-foreground">{B.trendIntro}</p>
      </div>
      <div className="space-y-2" aria-hidden>
        {statuses.map((s) => {
          const m = flowStatusMeta(s);
          const latest = [...days].reverse().find((d) => d.hasData)?.counts[s] ?? 0;
          return (
            <div key={s} className="grid grid-cols-[6.5rem_minmax(0,1fr)_2.5rem] items-end gap-2">
              <span className="flex items-center gap-1 text-xs">
                <m.Icon className={`size-3.5 ${m.text}`} />
                {m.label}
              </span>
              <div className="flex h-8 items-end gap-0.5 border-b border-border">
                {days.map((d) => (
                  <span
                    key={d.day}
                    title={d.hasData ? `${d.day} · ${m.label}: ${d.counts[s]}` : `${d.day} · ${B.trendNoData}`}
                    className="flex-1 rounded-t-sm"
                    style={{ height: d.hasData && d.counts[s] ? `${Math.max(8, (d.counts[s] / max) * 100)}%` : '0', background: m.fill }}
                  />
                ))}
              </div>
              <span className="text-right text-xs font-medium tabular-nums">{latest}</span>
            </div>
          );
        })}
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-brand">{B.showTable}</summary>
        <div className="mt-2 max-h-64 overflow-auto">
          <table className="w-full text-left tabular-nums">
            <caption className="sr-only">{B.trend}</caption>
            <thead>
              <tr>
                <th scope="col" className="pr-2">
                  {B.day}
                </th>
                {statuses.map((s) => (
                  <th key={s} scope="col" className="pr-2 text-right">
                    {t.flows.status[s].label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days
                .filter((d) => d.hasData)
                .map((d) => (
                  <tr key={d.day} className="border-t">
                    <th scope="row" className="pr-2 font-normal">
                      {d.day}
                    </th>
                    {statuses.map((s) => (
                      <td key={s} className="pr-2 text-right">
                        {d.counts[s]}
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function WorkList({
  rows,
  sys,
  attributes,
  projectPath,
  timezone,
  now,
  filtered,
}: {
  rows: Row[];
  sys: { source: string; target: string };
  attributes: string[];
  projectPath: string;
  timezone: string;
  now: Date;
  filtered: boolean;
}) {
  if (rows.length === 0) return <p className="rounded-md border bg-surface p-4 text-sm text-muted-foreground">{filtered ? B.noMatch : B.noOrders}</p>;
  return (
    <div className="overflow-x-auto rounded-md border bg-surface">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{B.columns.key}</TableHead>
            <TableHead>{B.columns.ids}</TableHead>
            {attributes.map((a) => (
              <TableHead key={a}>{a}</TableHead>
            ))}
            <TableHead>{B.columns.status}</TableHead>
            <TableHead>{B.columns.problem}</TableHead>
            <TableHead>{B.columns.age}</TableHead>
            <TableHead>{B.columns.owner}</TableHead>
            <TableHead>{B.columns.due}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="align-top">
                <Link href={`${projectPath}/orders/${r.id}`} className="font-mono font-medium text-brand hover:underline" aria-label={B.openOrder(r.flowKey)}>
                  {r.flowKey}
                </Link>
              </TableCell>
              <TableCell className="align-top font-mono text-xs whitespace-nowrap">
                <span className="block">
                  <span className="text-muted-foreground">{sys.source}:</span> {r.sourceId ?? '—'}
                </span>
                <span className="block">
                  <span className="text-muted-foreground">{sys.target}:</span> {r.targetId ?? '—'}
                </span>
              </TableCell>
              {attributes.map((a) => (
                <TableCell key={a} className="align-top text-xs">
                  {r.attributes[a] === null || r.attributes[a] === undefined ? '—' : String(r.attributes[a])}
                </TableCell>
              ))}
              <TableCell className="space-y-1 align-top">
                <FlowStatusBadge status={r.status} />
                {r.tier !== 'MATCH' ? <TierBadge tier={r.tier} size="sm" className="ml-1" /> : null}
              </TableCell>
              <TableCell className="max-w-sm align-top text-xs">
                {r.firstProblem ? (
                  <>
                    <span className="block font-medium">{r.firstProblem.rule ?? r.firstProblem.detail}</span>
                    <span className="block text-muted-foreground">
                      {[r.firstProblem.stageLabel, r.firstProblem.system === 'source' ? sys.source : r.firstProblem.system === 'target' ? sys.target : null].filter(Boolean).join(' · ')}
                      {r.firstProblem.rule ? ` · ${r.firstProblem.detail}` : ''}
                    </span>
                  </>
                ) : (
                  <span className="text-muted-foreground">{B.noProblem}</span>
                )}
              </TableCell>
              <TableCell className="align-top text-xs whitespace-nowrap">
                {r.closedAt ? B.closed(formatDateTime(r.closedAt, timezone)) : humanMinutes((now.getTime() - new Date(r.startedAt).getTime()) / 60000)}
              </TableCell>
              <TableCell className="align-top text-xs">{r.owner?.name ?? <span className="text-muted-foreground">{B.unassigned}</span>}</TableCell>
              <TableCell className="align-top text-xs whitespace-nowrap">
                {r.dueAt ? (
                  <span className={r.overdue ? 'inline-flex items-center gap-1 font-medium text-status-fail' : ''}>
                    {r.overdue ? <AlertTriangle className="size-3.5" aria-hidden /> : null}
                    {formatDateTime(r.dueAt, timezone)}
                    {r.overdue ? <span className="sr-only">{` (${B.overdue})`}</span> : null}
                  </span>
                ) : (
                  '—'
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
