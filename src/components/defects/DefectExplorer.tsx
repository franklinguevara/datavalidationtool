'use client';

import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Copy, MessageSquare, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { CommentThread, useComments } from '@/components/Comments';
import { byTier, StatusBadge, TierBadge, tierCountList } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import { formatCount } from '@/lib/format';
import { describePattern, primaryPattern } from '@/lib/rules/patterns';
import { effectiveTier, TIER_DISPLAY_ORDER, type RuleTier } from '@/lib/rules/tiers';
import {
  keyColumnsOf,
  orderedRow,
  rowPreview,
  rowText,
  sideCell,
  type ResultColumns,
} from '@/lib/defect-display';
import { SetTierDialog } from './SetTierDialog';
import { Difference, KeyValue, RawValue, SideValue, defectTypeLabel, pairs } from './values';

export interface ExplorerDefect {
  id: string;
  type: string;
  key: unknown;
  column: string | null;
  sourceValue: string | null;
  targetValue: string | null;
  count: number;
  row: unknown;
  status: 'OPEN' | 'ACCEPTED';
  acceptedBy: string | null;
  acceptedAt: string | null;
  acceptanceReason: string | null;
  comments: number;
  /** Tier as classified by the rules (SPEC_MONITORS_AND_RULES §7.2); null/absent before classification. */
  tier?: RuleTier | null;
  ruleName?: string | null;
  /** Detected patterns, most specific first (§9.2): stored for Review differences and analyst decisions. */
  patterns?: string[] | null;
  /** The rules' tier when an analyst decision changed it (D-132), and who decided. */
  rawTier?: RuleTier | null;
  decidedBy?: string | null;
}

/** Effective tier (§8): a defect accepted through Phase 2 counts as Expected. */
const tierOf = (d: ExplorerDefect): RuleTier | null =>
  effectiveTier({ tier: d.tier ?? null, status: d.status });
const TIER_PARAM = new Set<string>(TIER_DISPLAY_ORDER);

type StatusFilter = 'ALL' | 'OPEN' | 'ACCEPTED';
type Selection = { defectIds: string[] } | { checkResultId: string; type: string };

const COLUMNS = [
  'select',
  'tier',
  'type',
  'key',
  'column',
  'source',
  'target',
  'difference',
  'count',
  'status',
  'open',
] as const;
type Col = (typeof COLUMNS)[number];
const DEFAULT_WIDTHS: Record<Col, number> = {
  select: 44,
  tier: 200,
  type: 136,
  key: 160,
  column: 120,
  source: 180,
  target: 180,
  difference: 128,
  count: 64,
  status: 120,
  open: 48,
};
const RESIZABLE: Col[] = ['tier', 'type', 'key', 'column', 'source', 'target', 'difference'];
const ROW_ESTIMATE = 44;

/**
 * Run report defect detail (DESIGN_SPEC §6.4): filter chips by type with counts, column filter,
 * key search, review-status filter, a virtualised table (smooth with 10,000 rows, real <table>
 * with ARIA row counts), resizable columns, copy-on-click values, a bulk action bar when rows are
 * selected, and a right-side panel per defect for its diff, full row, acceptance and comments.
 * Every action goes through the existing API, which checks permissions again.
 */
export function DefectExplorer({
  runId,
  checkResultId,
  checkName,
  columns,
  defects,
  canAccept,
  canComment,
  finished,
  initial,
  classified = false,
  canSetTier = false,
}: {
  runId: string;
  checkResultId: string;
  checkName: string;
  /** Result columns in query order, to order stored rows (D-098). */
  columns: ResultColumns;
  defects: ExplorerDefect[];
  canAccept: boolean;
  canComment: boolean;
  finished: boolean;
  initial: { type?: string; column?: string; q?: string; status?: string; tier?: string };
  /** The run was classified by deviation rules: show tiers, tier chips and rule names. */
  classified?: boolean;
  /** `defect:setTier` and the decisions API (§8): show Set tier (single and bulk). */
  canSetTier?: boolean;
}) {
  const router = useRouter();
  const { comments, reload } = useComments(checkResultId);
  const [type, setType] = useState<string | null>(initial.type ?? null);
  const [column, setColumn] = useState(initial.column ?? '');
  const [q, setQ] = useState(initial.q ?? '');
  const [tier, setTier] = useState<string | null>(
    classified && initial.tier && TIER_PARAM.has(initial.tier) ? initial.tier : null,
  );
  const [status, setStatus] = useState<StatusFilter>(
    initial.status === 'OPEN' || initial.status === 'ACCEPTED' ? initial.status : 'ALL',
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState<string | null>(null);
  const [accepting, setAccepting] = useState<Selection | null>(null);
  const [reason, setReason] = useState('');
  const [rule, setRule] = useState(false);
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState(false);
  const [widths, setWidths] = useState(DEFAULT_WIDTHS);
  const [settingTier, setSettingTier] = useState<string[] | null>(null);
  const canDecide = canSetTier && classified && finished;
  const selectable = (canAccept || canDecide) && finished;

  // Filter state lives in the URL so a filtered view can be shared or reloaded.
  useEffect(() => {
    const u = new URL(window.location.href);
    const set = (k: string, v: string | null) => (v ? u.searchParams.set(k, v) : u.searchParams.delete(k));
    set('type', type);
    set('column', column.trim() || null);
    set('q', q.trim() || null);
    set('status', status === 'ALL' ? null : status);
    set('tier', tier);
    window.history.replaceState(window.history.state, '', u);
  }, [type, column, q, status, tier]);

  /** Effective tier counts for the chips, worst first (§12.5). */
  const tierCounts = useMemo(() => {
    if (!classified) return [];
    const c = { expected: 0, review: 0, extreme: 0 };
    for (const d of defects) {
      const x = tierOf(d);
      if (x === 'EXPECTED') c.expected++;
      else if (x === 'REVIEW') c.review++;
      else if (x === 'EXTREME') c.extreme++;
    }
    return tierCountList(c);
  }, [defects, classified]);

  const typeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of defects) m.set(d.type, (m.get(d.type) ?? 0) + 1);
    return [...m.entries()];
  }, [defects]);

  const shown = useMemo(() => {
    const col = column.trim().toLowerCase();
    const query = q.trim().toLowerCase();
    const list = defects.filter(
      (d) =>
        (!tier || tierOf(d) === tier) &&
        (!type || d.type === type) &&
        (status === 'ALL' || d.status === status) &&
        (!col || (d.column ?? '').toLowerCase().includes(col)) &&
        (!query || (pairs(d.key) ?? pairs(d.row) ?? '').toLowerCase().includes(query)),
    );
    // Classified runs list the worst differences first (Extreme → Review → Expected); stable otherwise.
    return classified
      ? list
          .map((d, i) => [d, i] as const)
          .sort((a, b) => byTier(tierOf(a[0]), tierOf(b[0])) || a[1] - b[1])
          .map(([d]) => d)
      : list;
  }, [defects, type, column, q, status, tier, classified]);

  const scrollRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns functions React Compiler can't memoize; this component isn't compiled-memoized
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE,
    overscan: 12,
  });
  const items = virtualizer.getVirtualItems();
  const padTop = items.length ? items[0].start : 0;
  const padBottom = items.length ? virtualizer.getTotalSize() - items[items.length - 1].end : 0;
  /** Not every shown row is in the DOM (virtualised), so the table can't be printed as is. */
  const partial = items.length < shown.length;

  const selectedDefects = defects.filter((d) => selected.has(d.id));
  const selectedOpen = selectedDefects.filter((d) => d.status === 'OPEN').length;
  const selectedAccepted = selectedDefects.length - selectedOpen;
  const allShownSelected = shown.length > 0 && shown.every((d) => selected.has(d.id));
  const panelDefect = panel ? (defects.find((d) => d.id === panel) ?? null) : null;

  const toggle = useCallback(
    (id: string) =>
      setSelected((s) => {
        const n = new Set(s);
        if (n.has(id)) n.delete(id);
        else n.add(id);
        return n;
      }),
    [],
  );
  const refresh = () => {
    setSelected(new Set());
    router.refresh();
  };

  async function reopen(sel: Selection) {
    setBusy(true);
    try {
      const r = await api<{ reopened: number }>(`/api/runs/${runId}/defects/unaccept`, { body: sel });
      toast.success(t.defects.reopenedToast(r.reopened));
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    if (!accepting) return;
    setBusy(true);
    try {
      const r = await api<{ accepted: number; rules: number }>(`/api/runs/${runId}/defects/accept`, {
        body: {
          ...accepting,
          reason,
          createRule: rule,
          ruleExpiresAt: rule && expires ? new Date(`${expires}T23:59:59Z`).toISOString() : null,
        },
      });
      toast.success(t.defects.acceptedToast(r.accepted, r.rules));
      setAccepting(null);
      setReason('');
      setRule(false);
      setExpires('');
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function startResize(col: Col, e: React.PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const start = widths[col];
    const move = (ev: PointerEvent) =>
      setWidths((w) => ({ ...w, [col]: Math.max(72, start + ev.clientX - startX) }));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  const keyColumns = useMemo(() => keyColumnsOf(defects), [defects]);
  const filtersActive = Boolean(type || tier || column.trim() || q.trim() || status !== 'ALL');
  const c = t.defects.col;
  const headers: { col: Col; label: string; className?: string }[] = [
    ...(classified ? [{ col: 'tier' as const, label: t.tiers.col }] : []),
    { col: 'type', label: c.type },
    { col: 'key', label: t.defects.keyCol(keyColumns) },
    { col: 'column', label: c.column },
    { col: 'source', label: c.source },
    { col: 'target', label: c.target },
    { col: 'difference', label: c.difference },
    { col: 'count', label: c.count, className: 'text-right' },
    { col: 'status', label: c.status },
  ];

  return (
    <div className="space-y-4">
      {/* Toolbar: type chips, then search and filters */}
      <div className="space-y-3 print:hidden">
        {classified ? (
          <div role="group" aria-label={t.tiers.filter} className="flex flex-wrap gap-2">
            <Chip active={!tier} onClick={() => setTier(null)} label={t.tiers.all} count={defects.length} />
            {tierCounts.map(({ tier: x, count }) => (
              <Chip
                key={x}
                active={tier === x}
                onClick={() => setTier(tier === x ? null : x)}
                label={<TierChipLabel tier={x} />}
                count={count}
              />
            ))}
          </div>
        ) : null}
        <div role="group" aria-label={t.defects.filterByType} className="flex flex-wrap gap-2">
          <Chip
            active={!type}
            onClick={() => setType(null)}
            label={t.defects.allTypes}
            count={defects.length}
          />
          {typeCounts.map(([ty, n]) => (
            <Chip
              key={ty}
              active={type === ty}
              onClick={() => setType(type === ty ? null : ty)}
              label={defectTypeLabel(ty)}
              count={n}
            />
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="relative block">
            <span className="sr-only">{t.defects.searchKey}</span>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              data-page-search
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t.defects.searchKeyPlaceholder}
              className="w-64 pl-8"
            />
          </label>
          <label className="block">
            <span className="sr-only">{t.defects.column}</span>
            <Input
              value={column}
              onChange={(e) => setColumn(e.target.value)}
              placeholder={t.defects.columnPlaceholder}
              className="w-48"
            />
          </label>
          <div
            role="radiogroup"
            aria-label={t.defects.statusFilter}
            className="inline-flex rounded-md border border-border-input bg-surface p-0.5"
          >
            {(['ALL', 'OPEN', 'ACCEPTED'] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={status === s}
                onClick={() => setStatus(s)}
                className={cn(
                  'h-7 rounded-sm px-3 text-sm font-medium text-muted-foreground',
                  status === s && 'bg-brand-tint text-foreground',
                )}
              >
                {s === 'ALL'
                  ? t.defects.statusAll
                  : s === 'OPEN'
                    ? t.defects.statusOpen
                    : t.defects.statusAccepted}
              </button>
            ))}
          </div>
          {filtersActive ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setType(null);
                setTier(null);
                setColumn('');
                setQ('');
                setStatus('ALL');
              }}
            >
              <X aria-hidden />
              {t.common.clearFilters}
            </Button>
          ) : null}
          <p aria-live="polite" className="ml-auto text-sm text-muted-foreground tabular-nums">
            {t.defects.matching(shown.length, defects.length)}
          </p>
        </div>
        {canAccept && selectable && type && !selected.size ? (
          <Button size="sm" variant="outline" onClick={() => setAccepting({ checkResultId, type })}>
            {t.defects.acceptAllOfType(defectTypeLabel(type))}
          </Button>
        ) : null}
      </div>

      {/* Virtualised table: real <table>, sticky header, spacer rows keep the scroll height. */}
      {shown.length === 0 ? (
        <p className="rounded-md border border-dashed bg-surface px-4 py-8 text-center text-sm text-muted-foreground">
          {t.defects.noMatch}
        </p>
      ) : (
        <div
          ref={scrollRef}
          className={cn(
            'relative max-h-[70vh] overflow-auto rounded-md border bg-surface',
            partial && 'print:hidden',
          )}
          tabIndex={0}
          aria-label={t.defects.caption(checkName)}
        >
          <table
            className="w-full table-fixed border-separate border-spacing-0 text-sm"
            aria-rowcount={shown.length + 1}
          >
            <caption className="sr-only">{t.defects.caption(checkName)}</caption>
            <colgroup>
              {COLUMNS.filter(
                (col) => (selectable || col !== 'select') && (classified || col !== 'tier'),
              ).map((col) => (
                <col key={col} style={{ width: widths[col] }} />
              ))}
            </colgroup>
            <thead className="sticky top-0 z-10 bg-surface-sunken shadow-sticky">
              <tr aria-rowindex={1}>
                {selectable ? (
                  <th scope="col" className="border-b px-3 py-2 print:hidden">
                    <Checkbox
                      aria-label={t.defects.selectAll}
                      checked={allShownSelected}
                      onCheckedChange={(v) => setSelected(v ? new Set(shown.map((d) => d.id)) : new Set())}
                    />
                  </th>
                ) : null}
                {headers.map((h) => (
                  <th
                    key={h.col}
                    scope="col"
                    className={cn(
                      'relative border-b px-3 py-2 text-left text-xs font-semibold text-muted-foreground',
                      h.col === 'open' && 'sticky right-0 bg-surface-sunken',
                      h.className,
                    )}
                  >
                    {h.label}
                    {RESIZABLE.includes(h.col) ? (
                      <span
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`Resize ${h.label}`}
                        aria-valuenow={widths[h.col]}
                        tabIndex={0}
                        onPointerDown={(e) => startResize(h.col, e)}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                            e.preventDefault();
                            const delta = e.key === 'ArrowRight' ? 16 : -16;
                            setWidths((w) => ({ ...w, [h.col]: Math.max(72, w[h.col] + delta) }));
                          }
                        }}
                        className="absolute top-1 right-0 bottom-1 w-1.5 cursor-col-resize rounded-sm hover:bg-brand/40 focus-visible:bg-brand/40 print:hidden"
                      />
                    ) : null}
                  </th>
                ))}
                <th scope="col" className="border-b px-3 py-2 print:hidden">
                  <span className="sr-only">{t.defects.details}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {padTop > 0 ? (
                <tr aria-hidden>
                  <td style={{ height: padTop }} colSpan={COLUMNS.length} />
                </tr>
              ) : null}
              {items.map((vi) => {
                const d = shown[vi.index];
                return (
                  <DefectRow
                    key={d.id}
                    d={d}
                    index={vi.index}
                    isSel={selected.has(d.id)}
                    selectable={selectable}
                    classified={classified}
                    measure={virtualizer.measureElement}
                    columns={columns}
                    keyColumns={keyColumns}
                    onToggle={toggle}
                    onOpen={setPanel}
                  />
                );
              })}
              {padBottom > 0 ? (
                <tr aria-hidden>
                  <td style={{ height: padBottom }} colSpan={COLUMNS.length} />
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}

      {/* Printing the virtualised table would drop the rows not rendered: point to the print view. */}
      {partial ? <p className="hidden text-sm print:block">{t.defects.printPartial(shown.length)}</p> : null}

      {/* Bulk action bar: appears when rows are selected (§6.4). */}
      {selectable && selected.size > 0 ? (
        <div
          role="region"
          aria-label={t.defects.selected(selected.size)}
          className="sticky bottom-4 z-20 flex flex-wrap items-center gap-3 rounded-lg border bg-surface-raised px-4 py-3 shadow-popover print:hidden"
        >
          <span className="text-sm font-medium" aria-live="polite">
            {t.defects.selected(selected.size)}
          </span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              {t.defects.clearSelection}
            </Button>
            {canDecide ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSettingTier(selectedDefects.map((d) => d.id))}
              >
                {t.defects.setTierN(selectedDefects.length)}
              </Button>
            ) : null}
            {canAccept && selectedAccepted ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  reopen({
                    defectIds: selectedDefects.filter((d) => d.status === 'ACCEPTED').map((d) => d.id),
                  })
                }
              >
                {t.defects.reopenN(selectedAccepted)}
              </Button>
            ) : null}
            {canAccept && selectedOpen ? (
              <Button
                size="sm"
                onClick={() =>
                  setAccepting({
                    defectIds: selectedDefects.filter((d) => d.status === 'OPEN').map((d) => d.id),
                  })
                }
              >
                {t.defects.acceptN(selectedOpen)}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Check-level comments */}
      <section className="rounded-md border bg-surface p-4">
        {comments ? (
          <CommentThread
            checkResultId={checkResultId}
            defectId={null}
            comments={comments}
            canComment={canComment}
            onChange={reload}
            title={t.report.commentsOnCheck(checkName)}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{t.common.loading}</p>
        )}
      </section>

      {/* Right-side panel per defect */}
      <Sheet open={panelDefect !== null} onOpenChange={(o) => !o && setPanel(null)}>
        <SheetContent side="right" className="w-full overflow-y-auto p-6 data-[side=right]:sm:max-w-xl">
          {panelDefect ? (
            <DefectPanel
              d={panelDefect}
              checkName={checkName}
              columns={columns}
              selectable={canAccept && selectable}
              classified={classified}
              busy={busy}
              onSetTier={canDecide ? () => setSettingTier([panelDefect.id]) : undefined}
              onAccept={() => setAccepting({ defectIds: [panelDefect.id] })}
              onReopen={() => reopen({ defectIds: [panelDefect.id] })}
              onCopy={copyValue}
              thread={
                comments ? (
                  <CommentThread
                    checkResultId={checkResultId}
                    defectId={panelDefect.id}
                    comments={comments}
                    canComment={canComment}
                    onChange={async () => {
                      await reload();
                      router.refresh();
                    }}
                    title={t.defects.commentsOnDefect}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">{t.common.loading}</p>
                )
              }
            />
          ) : null}
        </SheetContent>
      </Sheet>

      <SetTierDialog
        runId={runId}
        defectIds={settingTier}
        samePattern={samePatternFor(settingTier, defects)}
        onClose={() => setSettingTier(null)}
        onDone={() => {
          setSettingTier(null);
          refresh();
        }}
      />

      <Dialog open={accepting !== null} onOpenChange={(o) => !o && setAccepting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t.defects.acceptTitle(
                accepting && 'defectIds' in accepting
                  ? t.plural(accepting.defectIds.length, 'defect', 'defects')
                  : t.defects.allOfType(type ? defectTypeLabel(type) : '', checkName),
              )}
            </DialogTitle>
            <DialogDescription>{t.defects.acceptBody}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="accept-reason" className="text-sm font-medium">
              {t.defects.reason}
            </label>
            <p id="accept-reason-help" className="text-xs text-muted-foreground">
              {t.defects.reasonHelp}
            </p>
            <Textarea
              id="accept-reason"
              aria-describedby="accept-reason-help"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={2000}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={rule} onCheckedChange={(v) => setRule(Boolean(v))} />
            {t.defects.alsoFuture}
          </label>
          {rule ? (
            <div className="space-y-1.5">
              <label htmlFor="accept-expires" className="text-sm font-medium">
                {t.defects.ruleExpires}
              </label>
              <Input
                id="accept-expires"
                type="date"
                value={expires}
                onChange={(e) => setExpires(e.target.value)}
                className="w-48"
              />
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setAccepting(null)}>
              {t.common.cancel}
            </Button>
            <Button disabled={busy || reason.trim().length < 10} onClick={accept}>
              {t.defects.accept}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** "Same pattern" is offered when one difference with a detected pattern is being set (§8 bulk). */
function samePatternFor(ids: string[] | null, defects: readonly ExplorerDefect[]): { defectId: string; label: string } | null {
  if (ids?.length !== 1) return null;
  const d = defects.find((x) => x.id === ids[0]);
  if (!d?.patterns?.length) return null;
  const p = primaryPattern(d.patterns);
  return p === 'unexplained' ? null : { defectId: d.id, label: describePattern(p) };
}

function TierChipLabel({ tier }: { tier: RuleTier }) {
  return <TierBadge tier={tier} size="sm" className="-mx-1.5 bg-transparent" />;
}

/** Badge plus the rule that decided it (or the default / the acceptance). */
function TierCell({ d }: { d: ExplorerDefect }) {
  const rule =
    d.status === 'ACCEPTED'
      ? t.tiers.accepted(d.acceptedBy ?? t.common.none)
      : d.rawTier && d.decidedBy
        ? t.tiers.setBy(d.decidedBy)
        : (d.ruleName ?? (d.tier ? t.tiers.noRule : null));
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <TierBadge tier={tierOf(d)} size="sm" />
      {rule ? (
        <span
          className={cn(
            'max-w-full truncate text-xs',
            d.ruleName && d.status !== 'ACCEPTED' && !d.rawTier ? 'text-foreground' : 'text-muted-foreground',
          )}
          title={rule}
        >
          {rule}
        </span>
      ) : null}
      <PatternChips patterns={d.patterns} />
    </span>
  );
}

/** Detected patterns as small chips (§12.5): the two most specific value patterns, in words, the id on hover. */
export function PatternChips({ patterns }: { patterns?: string[] | null }) {
  // A structural pattern only repeats the defect type, which the row already shows.
  const shown = (patterns ?? []).filter((p) => !p.startsWith('struct:')).slice(0, 2);
  if (!shown.length) return null;
  return (
    <ul aria-label={t.defects.patterns} className="flex max-w-full flex-wrap gap-1">
      {shown.map((p) => (
        <li
          key={p}
          className="truncate rounded-sm border bg-surface-sunken px-1.5 py-0.5 text-[11px] leading-tight text-muted-foreground"
          title={p}
        >
          {describePattern(p)}
        </li>
      ))}
    </ul>
  );
}

function Chip({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: React.ReactNode;
  count: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex h-8 items-center gap-2 rounded-full border px-3 text-sm font-medium transition-colors',
        active
          ? 'border-brand bg-brand-tint text-foreground'
          : 'border-border-input bg-surface text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
      <span
        className={cn(
          'rounded-full px-1.5 text-xs tabular-nums',
          active ? 'bg-brand text-on-brand' : 'bg-surface-sunken',
        )}
      >
        {count.toLocaleString('en-US')}
      </span>
    </button>
  );
}

async function copyValue(v: string | null) {
  try {
    await navigator.clipboard.writeText(v ?? 'NULL');
    toast.success(t.common.copied);
  } catch {
    /* clipboard not available (insecure context): nothing to copy to */
  }
}

/**
 * One defect row. Memoised so scrolling re-renders only rows entering the window, not every
 * mounted row (10,000-defect check: DESIGN_SPEC §10).
 */
const DefectRow = memo(function DefectRow({
  d,
  index,
  isSel,
  selectable,
  classified,
  measure,
  columns,
  keyColumns,
  onToggle,
  onOpen,
}: {
  d: ExplorerDefect;
  index: number;
  isSel: boolean;
  selectable: boolean;
  classified: boolean;
  measure: (el: Element | null) => void;
  columns: ResultColumns;
  keyColumns: string[];
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const entries = orderedRow(d, columns);
  const row = rowText(entries);
  const preview = rowPreview(entries, keyColumns);
  const keyTitle = pairs(d.key) ?? (row ? `${t.defects.fullRow}: ${row}` : undefined);
  return (
    <tr
      key={d.id}
      data-index={index}
      ref={measure}
      aria-rowindex={index + 2}
      aria-selected={selectable ? isSel : undefined}
      className={cn('align-top hover:bg-surface-sunken/60', isSel && 'bg-brand-tint hover:bg-brand-tint')}
    >
      {selectable ? (
        <td className="border-b px-3 py-2.5 print:hidden">
          <Checkbox aria-label={t.defects.selectOne} checked={isSel} onCheckedChange={() => onToggle(d.id)} />
        </td>
      ) : null}
      {classified ? (
        <td className="border-b px-3 py-2">
          <TierCell d={d} />
        </td>
      ) : null}
      <td className="border-b px-3 py-2.5 text-xs">{defectTypeLabel(d.type)}</td>
      <td data-cell="name" className="truncate border-b px-3 py-2.5 font-mono text-xs" title={keyTitle}>
        <KeyValue keyValue={d.key} fallback={row ? `${t.defects.fullRow}: ${row}` : undefined} />
      </td>
      <td data-cell="name" className="truncate border-b px-3 py-2.5 font-mono text-xs">
        {d.column ?? t.common.none}
      </td>
      {(['source', 'target'] as const).map((side) => (
        <td key={side} data-cell="value" className="border-b px-1 py-1.5 font-mono text-xs">
          {sideCell(d, side).kind === 'value' ? (
            <CopyCell value={side === 'source' ? d.sourceValue : d.targetValue} onCopy={copyValue}>
              <SideValue d={d} side={side} />
            </CopyCell>
          ) : (
            <span className="block px-2 py-1">
              <SideValue
                d={d}
                side={side}
                row={
                  <button
                    type="button"
                    onClick={() => onOpen(d.id)}
                    title={preview ? t.defects.showRow(preview) : undefined}
                    className="max-w-full truncate rounded-sm text-left text-brand hover:underline"
                  >
                    {preview ?? t.defects.rowPresent}
                  </button>
                }
              />
            </span>
          )}
        </td>
      ))}
      <td className="border-b px-3 py-2.5 text-xs">
        <Difference d={d} />
      </td>
      <td className="border-b px-3 py-2.5 text-right text-xs tabular-nums">{formatCount(d.count)}</td>
      <td className="border-b px-3 py-2">
        <span className="flex items-center gap-1.5">
          <StatusBadge status={d.status === 'ACCEPTED' ? 'ACCEPTED' : 'OPEN'} size="sm" />
          {d.comments ? (
            <span
              className="inline-flex items-center gap-0.5 text-xs text-muted-foreground"
              title={t.defects.comments(d.comments)}
            >
              <MessageSquare className="size-3.5" aria-hidden />
              <span className="sr-only">{t.defects.comments(d.comments)}</span>
              <span aria-hidden>{d.comments}</span>
            </span>
          ) : null}
        </span>
      </td>
      <td className="sticky right-0 border-b bg-surface px-2 py-1.5 text-right shadow-[-1px_0_0_var(--border)] print:hidden">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t.defects.openDetails}
          title={t.defects.openDetails}
          onClick={() => onOpen(d.id)}
        >
          <ChevronRight aria-hidden />
        </Button>
      </td>
    </tr>
  );
});

function CopyCell({
  value,
  onCopy,
  children,
}: {
  value: string | null;
  onCopy: (v: string | null) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={() => onCopy(value)}
      title={t.defects.copyValue}
      className="group/copy flex w-full items-start gap-1 rounded-sm px-2 py-1 text-left hover:bg-surface-sunken"
    >
      <span className="min-w-0 flex-1">{children}</span>
      <Copy
        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground opacity-0 group-hover/copy:opacity-100 group-focus-visible/copy:opacity-100"
        aria-hidden
      />
      <span className="sr-only">{t.defects.copyValue}</span>
    </button>
  );
}

function DefectPanel({
  d,
  checkName,
  columns,
  selectable,
  classified,
  busy,
  onAccept,
  onReopen,
  onSetTier,
  onCopy,
  thread,
}: {
  d: ExplorerDefect;
  checkName: string;
  columns: ResultColumns;
  selectable: boolean;
  classified: boolean;
  busy: boolean;
  onSetTier?: () => void;
  onAccept: () => void;
  onReopen: () => void;
  onCopy: (v: string | null) => void;
  thread: React.ReactNode;
}) {
  const key = pairs(d.key);
  const row = orderedRow(d, columns);
  const delta = <Difference d={d} />;
  return (
    <div className="space-y-6">
      <SheetHeader className="space-y-1 p-0">
        <SheetTitle className="text-lg">{defectTypeLabel(d.type)}</SheetTitle>
        <SheetDescription>
          <span className="font-mono">{checkName}</span>
          {key ? (
            <>
              {' · '}
              <span className="font-mono">{key}</span>
            </>
          ) : null}
        </SheetDescription>
      </SheetHeader>

      {classified ? (
        <div className="space-y-1">
          <TierBadge tier={tierOf(d)} />
          <p className="text-sm">
            <span className="text-muted-foreground">{t.tiers.rule}: </span>
            {d.ruleName ?? t.tiers.noRule}
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <StatusBadge status={d.status === 'ACCEPTED' ? 'ACCEPTED' : 'OPEN'} />
        {d.status === 'ACCEPTED' && d.acceptedBy ? (
          <span className="text-sm text-muted-foreground">
            {t.defects.acceptedBy(
              d.acceptedBy,
              d.acceptedAt ? new Date(d.acceptedAt).toLocaleDateString('en-US', { dateStyle: 'medium' }) : '',
            )}
          </span>
        ) : null}
      </div>
      {d.status === 'ACCEPTED' && d.acceptanceReason ? (
        <blockquote className="border-l-2 border-status-accepted pl-3 text-sm">
          {d.acceptanceReason}
        </blockquote>
      ) : null}

      {d.type === 'MISSING_IN_TARGET' || d.type === 'MISSING_IN_SOURCE' ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">{t.defects.fullRow}</h3>
          <p className="text-sm text-muted-foreground">
            {d.type === 'MISSING_IN_TARGET' ? t.defects.missingInTarget : t.defects.missingInSource}
          </p>
          {row ? (
            <dl className="divide-y rounded-md border text-sm">
              {row.map(([k, v]) => (
                <div key={k} className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-3 px-3 py-2">
                  <dt className="font-mono text-xs text-muted-foreground">{k}</dt>
                  <dd className="font-mono text-xs">
                    <RawValue v={v} />
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </section>
      ) : (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">
            {d.column ? (
              <>
                {t.defects.col.column}: <span className="font-mono">{d.column}</span>
              </>
            ) : (
              t.defects.col.difference
            )}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {(['source', 'target'] as const).map((side) => (
              <div key={side} className="rounded-md border p-3">
                <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-muted-foreground">
                  {side === 'source' ? t.defects.col.source : t.defects.col.target}
                  {sideCell(d, side).kind === 'value' ? (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t.defects.copyValue}
                      onClick={() => onCopy(side === 'source' ? d.sourceValue : d.targetValue)}
                    >
                      <Copy aria-hidden />
                    </Button>
                  ) : null}
                </div>
                <div className="font-mono text-sm">
                  <SideValue d={d} side={side} />
                </div>
              </div>
            ))}
          </div>
          <p className="text-sm">{delta}</p>
        </section>
      )}

      {selectable || onSetTier ? (
        <div className="flex gap-2">
          {onSetTier ? (
            <Button variant="outline" onClick={onSetTier}>
              {t.defects.setTier}
            </Button>
          ) : null}
          {!selectable ? null : d.status === 'OPEN' ? (
            <Button onClick={onAccept}>{t.defects.acceptN(1)}</Button>
          ) : (
            <Button variant="outline" disabled={busy} onClick={onReopen}>
              {t.defects.reopenN(1)}
            </Button>
          )}
        </div>
      ) : null}

      <section className="border-t pt-4">{thread}</section>
    </div>
  );
}
