'use client';

import { AlertTriangle, CheckCircle2, Download, Loader2, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { Button, buttonVariants } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import { parseReadiness, type CriterionResult, type ReadinessGroup } from '@/lib/flows/readiness';
import { formatDateTime } from '@/lib/format';

const R = t.flows.readiness;
const C = R.config;

interface View {
  flows: { name: string; label: string }[];
  flow: { name: string; label: string; attributes: string[] } | null;
  yaml: string;
  isDefault: boolean;
  config: { windowDays: number };
  warnings: string[];
  result: { windowStart: string; windowEnd: string; pass: boolean; groups: (Omit<ReadinessGroup, 'criteria'> & { criteria: CriterionResult[] })[] } | null;
}

const valueText = (c: CriterionResult) => (c.value === null ? R.noEvidence : c.id === 'completed_rate_pct' ? R.percent(c.value) : c.value.toLocaleString('en-US'));
const limitText = (c: CriterionResult) => (c.gte !== undefined ? R.atLeast(c.gte) : R.atMost(c.max ?? 0));

/**
 * Readiness tab (FH §6.2): the project's criteria for one flow, pass/fail for all orders and per group (such as
 * region) with the current value, a daily trend over the window and links to the orders that block. Exports
 * (CSV/PDF, `readiness:export`) are audited. People with `flow:edit` change the criteria YAML here.
 */
export function ReadinessPanel({ projectId, projectPath, timezone, canEdit, canExport }: { projectId: string; projectPath: string; timezone: string; canEdit: boolean; canExport: boolean }) {
  const id = useId();
  const [flow, setFlow] = useState<string>('');
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<string | null>(null);
  const key = `${flow}#${reload}`;

  useEffect(() => {
    const ctl = new AbortController();
    api<View>(`/api/projects/${projectId}/readiness${flow ? `?flow=${encodeURIComponent(flow)}` : ''}`, { signal: ctl.signal })
      .then((v) => {
        setView(v);
        setError(null);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!ctl.signal.aborted) setLoaded(key);
      });
    return () => ctl.abort();
  }, [projectId, flow, key]);

  if (!view && loaded !== key) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {t.common.loading}
      </p>
    );
  }
  if (error && !view) {
    return (
      <p role="alert" className="flex items-center gap-2 text-sm font-medium text-status-fail">
        <AlertTriangle className="size-4" aria-hidden />
        {error}
      </p>
    );
  }
  if (!view?.flow || !view.result) return <p className="text-sm text-muted-foreground">{R.noFlows}</p>;
  const res = view.result;
  const q = `?flow=${encodeURIComponent(view.flow.name)}`;

  return (
    <div className="space-y-6" aria-busy={loaded !== key}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{R.heading}</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">{R.intro(view.config.windowDays)}</p>
        </div>
        {canExport ? (
          <div className="flex flex-col items-end gap-1">
            <div className="flex gap-2">
              <a href={`/api/projects/${projectId}/readiness/export.csv${q}`} className={buttonVariants({ variant: 'outline', size: 'sm' })} download>
                <Download aria-hidden />
                {R.exportCsv}
              </a>
              <a href={`/api/projects/${projectId}/readiness/export.pdf${q}`} className={buttonVariants({ variant: 'outline', size: 'sm' })} download>
                <Download aria-hidden />
                {R.exportPdf}
              </a>
            </div>
            <p className="text-xs text-muted-foreground">{R.exportNote}</p>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-end gap-4">
        {view.flows.length > 1 ? (
          <Field label={R.flow} id={`${id}-flow`} className="w-64">
            <NativeSelect id={`${id}-flow`} value={view.flow.name} onChange={(e) => setFlow(e.target.value)}>
              {view.flows.map((f) => (
                <option key={f.name} value={f.name}>
                  {f.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        <p className={`inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-base font-semibold ${res.pass ? 'border-status-pass/40 bg-status-pass-bg text-status-pass' : 'border-status-fail/40 bg-status-fail-bg text-status-fail'}`} role="status">
          {res.pass ? <CheckCircle2 className="size-5" aria-hidden /> : <XCircle className="size-5" aria-hidden />}
          {res.pass ? R.overall.pass : R.overall.fail}
        </p>
        <p className="text-sm text-muted-foreground">{R.asOf(formatDateTime(res.windowEnd, timezone))}</p>
      </div>

      {view.warnings.length ? (
        <ul className="space-y-1 rounded-md border border-l-4 border-l-status-warning bg-status-warning-bg p-3 text-sm">
          {view.warnings.map((w) => (
            <li key={w}>
              <span className="font-semibold">{C.warning}:</span> {w}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="space-y-4">
        {res.groups.map((g) => (
          <GroupCard key={g.label} group={g} projectPath={projectPath} />
        ))}
      </div>

      <CriteriaEditor projectId={projectId} yaml={view.yaml} isDefault={view.isDefault} canEdit={canEdit} onSaved={() => setReload((n) => n + 1)} />
    </div>
  );
}

function PassFail({ pass, size = 'sm' }: { pass: boolean; size?: 'sm' | 'md' }) {
  const Icon = pass ? CheckCircle2 : XCircle;
  return (
    <span className={`inline-flex items-center gap-1 font-semibold ${pass ? 'text-status-pass' : 'text-status-fail'} ${size === 'md' ? 'text-sm' : 'text-xs'}`}>
      <Icon className={size === 'md' ? 'size-4' : 'size-3.5'} aria-hidden />
      {pass ? R.pass : R.fail}
    </span>
  );
}

function GroupCard({ group, projectPath }: { group: NonNullable<View['result']>['groups'][number]; projectPath: string }) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-h`} className="rounded-md border bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-2">
        <h3 id={`${id}-h`} className="font-semibold">
          {group.label} <span className="text-sm font-normal text-muted-foreground">· {R.orders(group.orders)}</span>
        </h3>
        <PassFail pass={group.pass} size="md" />
      </div>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-labelledby={`${id}-h`}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{R.criterion}</TableHead>
              <TableHead>{R.value}</TableHead>
              <TableHead>{R.limit}</TableHead>
              <TableHead>{R.result}</TableHead>
              <TableHead>{R.trend}</TableHead>
              <TableHead>{R.blocking}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {group.criteria.map((c) => (
              <TableRow key={c.id}>
                <TableCell className="align-top text-sm font-medium">{R.criteria[c.id]}</TableCell>
                <TableCell className="align-top text-sm tabular-nums">{valueText(c)}</TableCell>
                <TableCell className="align-top text-xs text-muted-foreground">{limitText(c)}</TableCell>
                <TableCell className="align-top">
                  <PassFail pass={c.pass} />
                </TableCell>
                <TableCell className="align-top">
                  <Sparkline criterion={c} group={group.label} />
                </TableCell>
                <TableCell className="max-w-xs align-top text-xs">
                  {c.blocking.length ? (
                    <>
                      <ul className="flex flex-wrap gap-1">
                        {c.blocking.map((b) => (
                          <li key={b.id}>
                            <Link
                              href={`${projectPath}/orders/${b.id}`}
                              className="inline-flex min-h-6 min-w-6 items-center justify-center rounded border px-1.5 font-mono text-brand underline underline-offset-2 hover:border-brand"
                              aria-label={t.flows.board.openOrder(b.flowKey)}
                            >
                              {b.flowKey}
                            </Link>
                          </li>
                        ))}
                      </ul>
                      {c.blockingCount > c.blocking.length ? <span className="text-muted-foreground">{R.more(c.blockingCount - c.blocking.length)}</span> : null}
                    </>
                  ) : (
                    '—'
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <TrendTable group={group} />
    </section>
  );
}

/**
 * One criterion's daily values as thin columns on a shared baseline (single series: no legend; the first and
 * last values are written beside it). Days without history (overdue triage) say so in text.
 */
function Sparkline({ criterion: c, group }: { criterion: CriterionResult; group: string }) {
  const vals = c.trend.map((d) => d.value);
  if (vals.every((v) => v === null)) return <span className="text-xs text-muted-foreground">{R.noHistory}</span>;
  const max = Math.max(1, ...vals.map((v) => v ?? 0));
  const W = 3;
  const GAP = 1;
  const H = 22;
  const width = vals.length * (W + GAP);
  const first = c.trend.find((d) => d.value !== null);
  const last = [...c.trend].reverse().find((d) => d.value !== null);
  const fmt = (v: number | null) => (v === null ? '—' : c.id === 'completed_rate_pct' ? R.percent(v) : String(v));
  return (
    <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
      <span className="tabular-nums">{fmt(first?.value ?? null)}</span>
      <svg width={width} height={H} role="img" aria-label={`${R.trendLabel(R.criteria[c.id], group)}: ${R.trendRange(fmt(first?.value ?? null), fmt(last?.value ?? null))}`}>
        <line x1={0} x2={width} y1={H - 0.5} y2={H - 0.5} stroke="var(--border)" strokeWidth={1} />
        {vals.map((v, i) =>
          v === null || v === 0 ? null : <rect key={i} x={i * (W + GAP)} y={H - 1 - (v / max) * (H - 2)} width={W} height={(v / max) * (H - 2)} rx={1} fill="var(--brand-primary)" opacity={0.75} />,
        )}
      </svg>
      <span className="tabular-nums font-medium text-foreground">{fmt(last?.value ?? null)}</span>
    </span>
  );
}

function TrendTable({ group }: { group: { label: string; criteria: CriterionResult[] } }) {
  const days = group.criteria[0]?.trend.map((d) => d.day) ?? [];
  return (
    <details className="border-t px-4 py-2 text-sm">
      <summary className="cursor-pointer text-brand">{R.showTrend}</summary>
      <div className="mt-2 max-h-72 overflow-auto" tabIndex={0} role="region" aria-label={`${R.trend}: ${group.label}`}>
        <table className="w-full text-xs">
          <thead>
            <tr>
              <th scope="col" className="px-2 py-1 text-left">
                {R.day}
              </th>
              {group.criteria.map((c) => (
                <th key={c.id} scope="col" className="px-2 py-1 text-right">
                  {R.criteria[c.id]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day, i) => (
              <tr key={day} className="border-t">
                <th scope="row" className="px-2 py-1 text-left font-normal tabular-nums">
                  {day}
                </th>
                {group.criteria.map((c) => {
                  const v = c.trend[i]?.value ?? null;
                  return (
                    <td key={c.id} className="px-2 py-1 text-right tabular-nums">
                      {v === null ? '—' : c.id === 'completed_rate_pct' ? R.percent(v) : v}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function CriteriaEditor({ projectId, yaml, isDefault, canEdit, onSaved }: { projectId: string; yaml: string; isDefault: boolean; canEdit: boolean; onSaved: () => void }) {
  const id = useId();
  const [text, setText] = useState(yaml);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = useMemo(() => parseReadiness(text), [text]);
  async function save(body: { yaml: string | null }) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ yaml: string }>(`/api/projects/${projectId}/readiness`, { method: 'PUT', body });
      setText(r.yaml);
      toast.success(C.saved);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="rounded-md border bg-surface p-4">
      <summary className="cursor-pointer font-semibold">
        {C.heading} <span className="text-sm font-normal text-muted-foreground">· {isDefault ? C.default : C.custom}</span>
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-sm text-muted-foreground">{C.intro}</p>
        {canEdit ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save({ yaml: text });
            }}
          >
            <Field label={C.heading} id={`${id}-yaml`} error={parsed.ok ? undefined : parsed.errors.map((x) => (x.line ? `Line ${x.line}: ${x.message}` : x.message)).join(' · ')}>
              <Textarea id={`${id}-yaml`} value={text} rows={12} spellCheck={false} className="font-mono text-xs" onChange={(e) => setText(e.target.value)} />
            </Field>
            {error ? (
              <p role="alert" className="text-sm font-medium text-status-fail">
                {error}
              </p>
            ) : null}
            <div className="flex gap-2">
              <Button type="submit" disabled={busy || !parsed.ok}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {busy ? C.saving : C.save}
              </Button>
              {!isDefault ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void save({ yaml: null })}>
                  {C.reset}
                </Button>
              ) : null}
            </div>
          </form>
        ) : (
          <>
            <pre className="overflow-x-auto rounded bg-surface-sunken p-3 font-mono text-xs" tabIndex={0}>
              {yaml}
            </pre>
            <p className="text-xs text-muted-foreground">{C.readOnly}</p>
          </>
        )}
      </div>
    </details>
  );
}
