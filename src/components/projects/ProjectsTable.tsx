'use client';

import { ArrowRight, ChevronDown, Search, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { cn } from 'cn';
import { EnabledToggle } from '@/components/EnabledToggle';
import { EngineTag } from '@/components/EngineTag';
import { byAttention, StatusBadge, statusMeta } from '@/components/status';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { t } from '@/i18n/en';
import { ENGINE_LABELS, formatCount } from '@/lib/format';
import { Sparkline } from './Sparkline';

export interface ProjectRow {
  id: string;
  name: string;
  description: string | null;
  href: string;
  source: { engine: string; label: string } | null;
  target: { engine: string; label: string } | null;
  lastRun: { status: string; href: string; relative: string; absolute: string; startedAt: string } | null;
  openDefects: number;
  recent: { id: string; status: string }[];
  scheduleSummary: string;
  schedule: 'MANUAL' | 'SCHEDULED' | 'PAUSED';
  enabled: boolean;
  nextRun: { relative: string; absolute: string } | null;
}

const STATUS_OPTIONS = ['FAILED', 'NEEDS_REVIEW', 'ERROR', 'RUNNING', 'PASSED_WITH_EXCEPTIONS', 'PASSED', 'SKIPPED', 'NOT_READY', 'NONE'];

const list = (v: string | null) => (v ? v.split(',').filter(Boolean) : []);

/**
 * Projects home table (§6.1): needs-attention-first sort, search and removable filter chips
 * (status, engine, schedule) kept in the URL, cards instead of a table on small screens.
 */
export function ProjectsTable({ rows, canToggle }: { rows: ProjectRow[]; canToggle: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [q, setQ] = useState(sp.get('q') ?? '');
  const status = list(sp.get('status'));
  const engine = list(sp.get('engine'));
  const schedule = list(sp.get('schedule'));

  const setParam = (key: string, values: string[] | string) => {
    const u = new URLSearchParams(sp.toString());
    const v = Array.isArray(values) ? values.join(',') : values;
    if (v) u.set(key, v);
    else u.delete(key);
    router.replace(`${pathname}${u.size ? `?${u}` : ''}`, { scroll: false });
  };
  const toggleIn = (key: string, current: string[], value: string) => setParam(key, current.includes(value) ? current.filter((x) => x !== value) : [...current, value]);

  const engines = useMemo(() => [...new Set(rows.flatMap((r) => [r.source?.engine, r.target?.engine]).filter((e): e is string => Boolean(e)))].sort(), [rows]);

  const shown = useMemo(() => {
    const query = q.trim().toLowerCase();
    return rows
      .filter(
        (r) =>
          (!query || r.name.toLowerCase().includes(query) || (r.description ?? '').toLowerCase().includes(query)) &&
          (!status.length || status.includes(r.lastRun?.status ?? 'NONE')) &&
          (!engine.length || engine.includes(r.source?.engine ?? '') || engine.includes(r.target?.engine ?? '')) &&
          (!schedule.length || schedule.includes(r.schedule)),
      )
      .sort((a, b) => byAttention(a.lastRun?.status ?? 'NONE', b.lastRun?.status ?? 'NONE') || (b.lastRun?.startedAt ?? '').localeCompare(a.lastRun?.startedAt ?? '') || a.name.localeCompare(b.name));
  }, [rows, q, status, engine, schedule]);

  const chips = [
    ...status.map((v) => ({ key: 'status', current: status, value: v, label: `${t.projects.filter.status}: ${statusMeta(v).label}` })),
    ...engine.map((v) => ({ key: 'engine', current: engine, value: v, label: `${t.projects.filter.engine}: ${ENGINE_LABELS[v] ?? v}` })),
    ...schedule.map((v) => ({ key: 'schedule', current: schedule, value: v, label: `${t.projects.filter.schedule}: ${t.projects.scheduleOptions[v]}` })),
  ];
  const c = t.projects.col;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative">
          <span className="sr-only">{t.projects.search}</span>
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            data-page-search
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setParam('q', e.target.value.trim());
            }}
            placeholder={t.projects.searchPlaceholder}
            className="w-64 pl-8"
          />
        </label>
        <FilterMenu label={t.projects.filter.status} options={STATUS_OPTIONS.map((v) => ({ value: v, label: statusMeta(v).label }))} selected={status} onToggle={(v) => toggleIn('status', status, v)} />
        {engines.length > 1 ? <FilterMenu label={t.projects.filter.engine} options={engines.map((v) => ({ value: v, label: ENGINE_LABELS[v] ?? v }))} selected={engine} onToggle={(v) => toggleIn('engine', engine, v)} /> : null}
        <FilterMenu label={t.projects.filter.schedule} options={Object.entries(t.projects.scheduleOptions).map(([value, label]) => ({ value, label }))} selected={schedule} onToggle={(v) => toggleIn('schedule', schedule, v)} />
        <p aria-live="polite" className="ml-auto text-sm text-muted-foreground">
          {t.projects.showing(shown.length, rows.length)}
        </p>
      </div>
      {chips.length ? (
        <ul className="flex flex-wrap items-center gap-2" aria-label={t.common.clearFilters}>
          {chips.map((ch) => (
            <li key={`${ch.key}-${ch.value}`}>
              <button
                type="button"
                onClick={() => toggleIn(ch.key, ch.current, ch.value)}
                aria-label={t.common.removeFilter(ch.label)}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-brand bg-brand-tint pr-2 pl-3 text-sm"
              >
                {ch.label}
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
          <li>
            <Button variant="ghost" size="sm" onClick={() => router.replace(pathname, { scroll: false })}>
              {t.common.clearFilters}
            </Button>
          </li>
        </ul>
      ) : null}

      {shown.length === 0 ? (
        <p className="rounded-md border border-dashed bg-surface px-4 py-10 text-center text-sm text-muted-foreground">{t.projects.noMatch}</p>
      ) : (
        <>
          {/* ≥ 768 px: table */}
          <div className="relative hidden overflow-x-auto rounded-md border bg-surface md:block">
            <table className="w-full text-sm">
              <thead className="bg-surface-sunken text-left text-xs whitespace-nowrap text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-semibold">{c.name}</th>
                  <th scope="col" className="px-4 py-2.5 font-semibold">{c.lastRun}</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-semibold">{c.openDefects}</th>
                  <th scope="col" className="hidden px-4 py-2.5 font-semibold xl:table-cell">{c.history}</th>
                  <th scope="col" className="px-4 py-2.5 font-semibold">{c.schedule}</th>
                  <th scope="col" className="px-4 py-2.5 font-semibold">{c.nextRun}</th>
                  <th scope="col" className="px-4 py-2.5 font-semibold">{c.enabled}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className="border-t align-middle hover:bg-surface-sunken/50">
                    <th scope="row" className="max-w-80 px-4 py-3 text-left font-normal">
                      <Link href={r.href} className="font-semibold text-brand hover:underline">
                        {r.name}
                      </Link>
                      <Databases source={r.source} target={r.target} />
                    </th>
                    <td className="px-4 py-3">
                      {r.lastRun ? (
                        <Link href={r.lastRun.href} className="group inline-flex items-center gap-2 whitespace-nowrap" title={r.lastRun.absolute}>
                          <StatusBadge status={r.lastRun.status} />
                          <span className="text-muted-foreground group-hover:text-foreground group-hover:underline">{r.lastRun.relative}</span>
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">{t.projects.neverRun}</span>
                      )}
                    </td>
                    <td className={cn('px-4 py-3 text-right tabular-nums', r.openDefects ? 'font-semibold text-status-fail' : 'text-muted-foreground')}>{formatCount(r.openDefects)}</td>
                    <td className="hidden px-4 py-3 xl:table-cell">
                      <Sparkline runs={r.recent} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">{r.enabled ? r.scheduleSummary : <span className="text-muted-foreground">{t.projects.paused}</span>}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {r.enabled && r.nextRun ? (
                        <span title={r.nextRun.absolute}>{r.nextRun.relative}</span>
                      ) : (
                        <span className="text-muted-foreground">{t.common.none}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {canToggle ? <EnabledToggle projectId={r.id} enabled={r.enabled} label={t.projects.enable(r.name)} /> : <span>{r.enabled ? t.common.yes : t.projects.paused}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* < 768 px: cards */}
          <ul className="space-y-3 md:hidden">
            {shown.map((r) => (
              <li key={r.id} className="space-y-3 rounded-md border bg-surface p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={r.href} className="font-semibold text-brand hover:underline">
                      {r.name}
                    </Link>
                    <Databases source={r.source} target={r.target} />
                  </div>
                  {r.lastRun ? <StatusBadge status={r.lastRun.status} /> : null}
                </div>
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  <dt className="text-muted-foreground">{c.lastRun}</dt>
                  <dd>{r.lastRun ? <Link href={r.lastRun.href} className="text-brand hover:underline">{r.lastRun.relative}</Link> : t.projects.neverRun}</dd>
                  <dt className="text-muted-foreground">{c.openDefects}</dt>
                  <dd className="tabular-nums">{formatCount(r.openDefects)}</dd>
                  <dt className="text-muted-foreground">{c.schedule}</dt>
                  <dd>{r.enabled ? r.scheduleSummary : t.projects.paused}</dd>
                </dl>
                <Sparkline runs={r.recent} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Databases({ source, target }: { source: ProjectRow['source']; target: ProjectRow['target'] }) {
  return (
    <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {source ? <EngineTag engine={source.engine} /> : null}
      <span className="truncate">{source?.label ?? t.common.none}</span>
      <ArrowRight className="size-3.5 shrink-0" aria-label={t.projects.to} />
      {target ? <EngineTag engine={target.engine} /> : null}
      <span className="truncate">{target?.label ?? t.common.none}</span>
    </span>
  );
}

function FilterMenu({ label, options, selected, onToggle }: { label: string; options: { value: string; label: string }[]; selected: string[]; onToggle: (v: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        {label}
        {selected.length ? <span className="rounded-full bg-brand px-1.5 text-xs text-on-brand">{selected.length}</span> : null}
        <ChevronDown aria-hidden className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{label}</DropdownMenuLabel>
          {options.map((o) => (
            <DropdownMenuCheckboxItem key={o.value} checked={selected.includes(o.value)} onCheckedChange={() => onToggle(o.value)}>
              {o.label}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
