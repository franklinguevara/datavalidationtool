'use client';

import { AlertTriangle, CheckCircle2, Loader2, Search, Users } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { TierBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';
import { CAUSE_CATEGORIES, OPEN_TRIAGE_STATUSES, TRIAGE_VIEWS } from '@/lib/validation/flow';
import { FlowStatusBadge } from './FlowStatusBadge';

const T = t.flows.triage;
const B = t.flows.board;
const RESOLVABLE = new Set(['HEALTHY', 'COMPLETED', 'CANCELLED']);
const BULK_VIEWS = new Set(['open', 'overdue', 'unassigned']);

interface Row {
  id: string;
  flowKey: string;
  sourceId: string | null;
  targetId: string | null;
  attributes: Record<string, string | number | boolean | null>;
  status: string;
  tier: string;
  firstProblem: { stageLabel: string | null; system: 'source' | 'target' | null; rule: string | null; detail: string } | null;
  owner: { id: string; name: string } | null;
  triageStatus: keyof typeof t.flows.order.triageStatus | null;
  cause: string | null;
  dueAt: string | null;
  overdue: boolean;
}
interface Data {
  flows: { name: string; label: string }[];
  flow: { name: string; systems: { source: string; target: string }; attributes: string[]; rules: string[] } | null;
  list?: { total: number; page: number; pageSize: number; rows: Row[] };
}
type Filters = Record<string, string>;

/**
 * Triage tab (FH §6.1, §7): the triage items of a flow, open first, with filters (item state, owner, cause,
 * rule, key map attributes such as region, any ID). People with `triage:update` change every open item the
 * filter matches at once (bulk assign by customer, region or rule), after confirming the count.
 */
export function TriagePanel({
  projectId,
  projectPath,
  timezone,
  canEdit,
  owners,
  currentUserId,
}: {
  projectId: string;
  projectPath: string;
  timezone: string;
  canEdit: boolean;
  owners: { id: string; name: string }[];
  currentUserId: string | null;
}) {
  const id = useId();
  const [filters, setFilters] = useState<Filters>({ triage: 'open' });
  const [draft, setDraft] = useState<Filters>({ triage: 'open' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  const query = useMemo(() => {
    const sp = new URLSearchParams({ view: 'all' });
    for (const [k, v] of Object.entries(filters)) if (v) sp.set(k, v);
    if (page > 1) sp.set('page', String(page));
    return sp.toString();
  }, [filters, page]);
  useEffect(() => {
    const ctl = new AbortController();
    api<Data>(`/api/projects/${projectId}/flow-board?${query}`, { signal: ctl.signal })
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!ctl.signal.aborted) setLoadedQuery(`${query}#${reload}`);
      });
    return () => ctl.abort();
  }, [projectId, query, reload]);
  const loading = loadedQuery !== `${query}#${reload}`;

  const apply = (next: Filters) => {
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v));
    setFilters(clean);
    setDraft(clean);
    setPage(1);
  };

  if (!data && loading) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {t.common.loading}
      </p>
    );
  }
  if (error && !data) {
    return (
      <p role="alert" className="flex items-center gap-2 text-sm font-medium text-status-fail">
        <AlertTriangle className="size-4" aria-hidden />
        {error}
      </p>
    );
  }
  if (!data?.flow) return <p className="text-sm text-muted-foreground">{B.noFlowsBody}</p>;
  const flow = data.flow;
  const sys = flow.systems;
  const list = data.list;
  const ownerOptions: [string, string][] = [...(currentUserId ? [[currentUserId, T.mine] as [string, string]] : []), ...owners.filter((o) => o.id !== currentUserId).map((o) => [o.id, o.name] as [string, string])];
  const bulkAllowed = canEdit && BULK_VIEWS.has(filters.triage ?? 'any') && (list?.total ?? 0) > 0;

  return (
    <div className="space-y-4" aria-busy={loading}>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{T.heading}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">{T.intro}</p>
      </div>
      <form
        className="grid items-end gap-3 rounded-md border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6"
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
        }}
      >
        {data.flows.length > 1 ? (
          <Choice label={B.flow} id={`${id}-flow`} value={draft.flow ?? flow.name} onChange={(v) => setDraft({ ...draft, flow: v })} options={data.flows.map((f) => [f.name, f.label])} />
        ) : null}
        <Choice label={T.show} id={`${id}-triage`} value={draft.triage ?? 'any'} onChange={(v) => setDraft({ ...draft, triage: v })} options={TRIAGE_VIEWS.map((v) => [v, T.views[v]])} />
        <Choice label={T.ownerFilter} id={`${id}-owner`} value={draft.owner ?? ''} onChange={(v) => setDraft({ ...draft, owner: v })} options={ownerOptions} any={T.anyOwner} />
        <Choice label={T.causeFilter} id={`${id}-cause`} value={draft.cause ?? ''} onChange={(v) => setDraft({ ...draft, cause: v })} options={CAUSE_CATEGORIES.map((c) => [c, T.causes[c]])} any={T.anyCause} />
        {flow.rules.length ? <Choice label={B.rule} id={`${id}-rule`} value={draft.rule ?? ''} onChange={(v) => setDraft({ ...draft, rule: v })} options={flow.rules.map((r) => [r, r])} any={B.any} /> : null}
        {flow.attributes.map((a) => (
          <Field key={a} label={a} id={`${id}-attr-${a}`}>
            <Input id={`${id}-attr-${a}`} value={draft[`attr.${a}`] ?? ''} onChange={(e) => setDraft({ ...draft, [`attr.${a}`]: e.target.value })} />
          </Field>
        ))}
        <Field label={B.search} id={`${id}-q`}>
          <Input id={`${id}-q`} type="search" value={draft.q ?? ''} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
        </Field>
        <div className="flex gap-2">
          <Button type="submit">
            <Search aria-hidden />
            {B.apply}
          </Button>
          <Button type="button" variant="outline" onClick={() => apply({ triage: 'open' })}>
            {B.clear}
          </Button>
        </div>
      </form>

      <p className="text-sm text-muted-foreground" role="status">
        {T.count(list?.total ?? 0)}
      </p>
      {bulkAllowed ? <BulkChange projectId={projectId} filters={filters} count={list!.total} owners={ownerOptions} onDone={() => setReload((n) => n + 1)} /> : null}

      {!list || list.rows.length === 0 ? (
        <p className="rounded-md border bg-surface p-4 text-sm text-muted-foreground">{T.empty}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{T.cols.order}</TableHead>
                {flow.attributes.map((a) => (
                  <TableHead key={a}>{a}</TableHead>
                ))}
                <TableHead>{T.cols.orderStatus}</TableHead>
                <TableHead>{T.cols.problem}</TableHead>
                <TableHead>{T.cols.item}</TableHead>
                <TableHead>{T.cols.owner}</TableHead>
                <TableHead>{T.cols.cause}</TableHead>
                <TableHead>{T.cols.due}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((r) => {
                const open = r.triageStatus !== null && (OPEN_TRIAGE_STATUSES as readonly string[]).includes(r.triageStatus);
                return (
                  <TableRow key={r.id}>
                    <TableCell className="align-top whitespace-nowrap">
                      <Link href={`${projectPath}/orders/${r.id}`} className="font-mono font-medium text-brand hover:underline" aria-label={B.openOrder(r.flowKey)}>
                        {r.flowKey}
                      </Link>
                      <span className="block font-mono text-xs text-muted-foreground">
                        {sys.source}: {r.sourceId ?? '—'} · {sys.target}: {r.targetId ?? '—'}
                      </span>
                    </TableCell>
                    {flow.attributes.map((a) => (
                      <TableCell key={a} className="align-top text-xs">
                        {r.attributes[a] === null || r.attributes[a] === undefined ? '—' : String(r.attributes[a])}
                      </TableCell>
                    ))}
                    <TableCell className="space-y-1 align-top">
                      <FlowStatusBadge status={r.status} />
                      {r.tier !== 'MATCH' ? <TierBadge tier={r.tier} size="sm" className="ml-1" /> : null}
                    </TableCell>
                    <TableCell className="max-w-xs align-top text-xs">
                      {r.firstProblem ? (
                        <>
                          <span className="block font-medium">{r.firstProblem.rule ?? r.firstProblem.detail}</span>
                          <span className="block text-muted-foreground">{[r.firstProblem.stageLabel, r.firstProblem.system === 'source' ? sys.source : r.firstProblem.system === 'target' ? sys.target : null].filter(Boolean).join(' · ')}</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">{B.noProblem}</span>
                      )}
                    </TableCell>
                    <TableCell className="align-top text-xs whitespace-nowrap">
                      <span className="font-medium">{r.triageStatus ? t.flows.order.triageStatus[r.triageStatus] : '—'}</span>
                      {open && RESOLVABLE.has(r.status) ? (
                        <span className="mt-1 flex items-center gap-1 text-status-pass" title={T.readyHint}>
                          <CheckCircle2 className="size-3.5" aria-hidden />
                          {T.readyToResolve}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="align-top text-xs">{r.owner?.name ?? <span className="text-muted-foreground">{B.unassigned}</span>}</TableCell>
                    <TableCell className="align-top text-xs">{r.cause ? T.causes[r.cause as keyof typeof T.causes] : <span className="text-muted-foreground">{T.noCause}</span>}</TableCell>
                    <TableCell className="align-top text-xs whitespace-nowrap">
                      {r.dueAt ? (
                        <span className={r.overdue ? 'inline-flex items-center gap-1 font-medium text-status-fail' : ''}>
                          {r.overdue ? <AlertTriangle className="size-3.5" aria-hidden /> : null}
                          {formatDateTime(r.dueAt, timezone)}
                          {r.overdue ? <span className="ml-1">{T.overdue}</span> : null}
                        </span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {list && list.total > list.pageSize ? (
        <nav aria-label={t.pager.label} className="flex items-center gap-3 text-sm">
          <Button variant="outline" size="sm" disabled={list.page <= 1} onClick={() => setPage(list.page - 1)}>
            {t.pager.previous}
          </Button>
          <span className="tabular-nums">{t.pager.page(list.page, Math.ceil(list.total / list.pageSize))}</span>
          <Button variant="outline" size="sm" disabled={list.page * list.pageSize >= list.total} onClick={() => setPage(list.page + 1)}>
            {t.pager.next}
          </Button>
        </nav>
      ) : null}
    </div>
  );
}

function Choice({ label, id, value, onChange, options, any }: { label: string; id: string; value: string; onChange: (v: string) => void; options: readonly (readonly [string, string])[]; any?: string }) {
  return (
    <Field label={label} id={id}>
      <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {any ? <option value="">{any}</option> : null}
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

const KEEP = '__keep';
const NONE = '__none';

function BulkChange({ projectId, filters, count, owners, onDone }: { projectId: string; filters: Filters; count: number; owners: [string, string][]; onDone: () => void }) {
  const id = useId();
  const [owner, setOwner] = useState(KEEP);
  const [status, setStatus] = useState(KEEP);
  const [cause, setCause] = useState(KEEP);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set: Record<string, string | null> = {};
  if (owner !== KEEP) set.ownerUserId = owner === NONE ? null : owner;
  if (status !== KEEP) set.status = status;
  if (cause !== KEEP) set.causeCategory = cause === NONE ? null : cause;
  const tooMany = count > 1000;

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const filter: Record<string, unknown> = { view: 'all' };
      const attrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(filters)) {
        if (k.startsWith('attr.')) attrs[k.slice(5)] = v;
        else filter[k] = v;
      }
      filter.attrs = attrs;
      const r = await api<{ updated: number }>('/api/flow-instances/bulk-triage', { method: 'POST', body: { projectId, filter, set, expected: count } });
      toast.success(T.bulk.done(r.updated));
      setConfirming(false);
      setOwner(KEEP);
      setStatus(KEEP);
      setCause(KEEP);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${id}-h`} className="space-y-3 rounded-md border bg-surface p-3">
      <div>
        <h3 id={`${id}-h`} className="flex items-center gap-2 text-sm font-semibold">
          <Users className="size-4" aria-hidden />
          {T.bulk.heading}
        </h3>
        <p className="text-xs text-muted-foreground">{T.bulk.intro(count)}</p>
      </div>
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Choice label={T.bulk.owner} id={`${id}-owner`} value={owner} onChange={setOwner} options={[[KEEP, T.bulk.keep], [NONE, T.bulk.unassign], ...owners]} />
        <Choice label={T.bulk.status} id={`${id}-status`} value={status} onChange={setStatus} options={[[KEEP, T.bulk.keep], ...OPEN_TRIAGE_STATUSES.map((s) => [s, t.flows.order.triageStatus[s]] as [string, string])]} />
        <Choice label={T.bulk.cause} id={`${id}-cause`} value={cause} onChange={setCause} options={[[KEEP, T.bulk.keep], [NONE, T.noCause], ...CAUSE_CATEGORIES.map((c) => [c, T.causes[c]] as [string, string])]} />
        <Button type="button" variant="outline" disabled={!Object.keys(set).length || tooMany} onClick={() => setConfirming(true)}>
          {T.bulk.apply(count)}
        </Button>
      </div>
      {tooMany ? <p className="text-xs text-status-fail">{T.bulk.tooMany}</p> : null}
      <Dialog
        open={confirming}
        onOpenChange={(o) => {
          if (!o) {
            setConfirming(false);
            setError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{T.bulk.confirm(count)}</DialogTitle>
            <DialogDescription>{T.bulk.intro(count)}</DialogDescription>
          </DialogHeader>
          {error ? (
            <p role="alert" className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-3 text-sm font-semibold text-status-fail">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {t.common.cancel}
            </Button>
            <Button onClick={run} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {T.bulk.apply(count)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
