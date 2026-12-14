'use client';
import { ShieldCheck, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { runDisplayStatus, StatusBadge, statusMeta } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import { formatCount, formatDateTime, formatDuration } from '@/lib/format';
import type { RunListItem } from '@/lib/repos/projects';

const r$ = t.project.runs;

/**
 * Runs history (P2 §8.2, DESIGN_SPEC §6.3): effective status (with the original when different),
 * sign-off marker, "signed-off only" filter, multi-select + bulk delete for `report:delete`.
 */
export function RunsHistory({ basePath, runs, timezone, canDelete }: { basePath: string; runs: RunListItem[]; timezone: string; canDelete: boolean }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [signedOnly, setSignedOnly] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  if (!runs.length) return <p className="rounded-md border border-dashed bg-surface px-4 py-10 text-center text-sm text-muted-foreground">{r$.empty}</p>;
  const shown = signedOnly ? runs.filter((r) => r.signedOff) : runs;
  const selectable = (r: RunListItem) => canDelete && r.status !== 'RUNNING';
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const c = r$.col;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <Checkbox checked={signedOnly} onCheckedChange={(v) => setSignedOnly(Boolean(v))} />
          {r$.signedOnly}
        </label>
        {canDelete && selected.length > 0 ? (
          <Button size="sm" variant="destructive" onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden />
            {r$.deleteN(selected.length)}
          </Button>
        ) : null}
      </div>
      <div className="relative overflow-x-auto rounded-md border bg-surface">
        <table className="w-full min-w-[52rem] text-sm">
          <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
            <tr>
              {canDelete ? (
                <th scope="col" className="w-10 px-3 py-2.5">
                  <span className="sr-only">{t.defects.selectOne}</span>
                </th>
              ) : null}
              <th scope="col" className="px-4 py-2.5 font-semibold">{c.started}</th>
              <th scope="col" className="px-4 py-2.5 font-semibold">{c.status}</th>
              <th scope="col" className="px-4 py-2.5 font-semibold">{c.trigger}</th>
              <th scope="col" className="px-4 py-2.5 text-right font-semibold">{c.duration}</th>
              <th scope="col" className="px-4 py-2.5 text-right font-semibold">{c.passed}</th>
              <th scope="col" className="px-4 py-2.5 text-right font-semibold">{c.failed}</th>
              <th scope="col" className="px-4 py-2.5 text-right font-semibold">{c.errored}</th>
              <th scope="col" className="px-4 py-2.5 text-right font-semibold">{c.defects}</th>
              <th scope="col" className="px-4 py-2.5">
                <span className="sr-only">{r$.view}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const when = formatDateTime(r.startedAt, timezone);
              return (
                <tr key={r.id} className="border-t align-top hover:bg-surface-sunken/50">
                  {canDelete ? (
                    <td className="px-3 py-3">{selectable(r) ? <Checkbox aria-label={r$.select(when)} checked={selected.includes(r.id)} onCheckedChange={() => toggle(r.id)} /> : null}</td>
                  ) : null}
                  <td className="px-4 py-3 whitespace-nowrap">{when}</td>
                  <td className="px-4 py-3">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={runDisplayStatus(r)} />
                      {r.signedOff ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-status-pass">
                          <ShieldCheck className="size-3.5" aria-hidden />
                          {r$.signedOff}
                        </span>
                      ) : null}
                    </span>
                    {/* Classified runs show their tier status (A3); the Phase 1 "originally" note applies to the others. */}
                    {!(r as { tierStatus?: string | null }).tierStatus && r.status !== r.rawStatus ? <p className="mt-1 text-xs text-muted-foreground">{t.report.originally(statusMeta(r.rawStatus).label)}</p> : null}
                    {r.statusReason && (
                      <p className="mt-1 max-w-xs truncate text-xs text-muted-foreground" title={r.statusReason}>
                        {r.statusReason}
                      </p>
                    )}
                    {r.status === 'RUNNING' ? <RunProgress done={(r.checksPassed ?? 0) + (r.checksFailed ?? 0) + (r.checksErrored ?? 0)} total={r.checksTotal ?? 0} /> : null}
                  </td>
                  <td className="px-4 py-3">{r.trigger === 'MANUAL' ? t.report.manual : t.report.scheduled}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{r.status === 'RUNNING' ? r$.inProgress : formatDuration(r.durationMs)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatCount(r.checksPassed)}</td>
                  <td className={`px-4 py-3 text-right tabular-nums ${r.checksFailed ? 'font-semibold text-status-fail' : ''}`}>{formatCount(r.checksFailed)}</td>
                  <td className={`px-4 py-3 text-right tabular-nums ${r.checksErrored ? 'font-semibold text-status-error' : ''}`}>{formatCount(r.checksErrored)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatCount(r.defectsTotal)}</td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {r.status !== 'SKIPPED' && (
                      <Link href={`${basePath}/runs/${r.id}`} aria-label={r$.viewFrom(when)} className="font-medium text-brand hover:underline">
                        {r$.view}
                      </Link>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Dialog
        open={confirming}
        onOpenChange={(o) => {
          setConfirming(o);
          setTyped('');
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{r$.deleteTitle(selected.length)}</DialogTitle>
            <DialogDescription>{r$.deleteBody}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="bulk-delete-confirm" className="text-sm font-medium">
              {t.report.actions.typeToConfirm}
            </label>
            <Input id="bulk-delete-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={busy || typed !== 'delete'}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = await api<{ deleted: number }>('/api/runs/bulk-delete', { body: { runIds: selected } });
                  toast.success(r$.deleted(r.deleted));
                  setSelected([]);
                  setConfirming(false);
                  router.refresh();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {r$.deleteN(selected.length)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Live progress for a running run (§6.3): a smooth bar and "Check 3 of 12". */
export function RunProgress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="mt-2 w-48 space-y-1" aria-live="polite">
      <div role="progressbar" aria-label={t.project.runningProgress(done, total)} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} className="h-1.5 overflow-hidden rounded-full border border-status-running/30 bg-surface">
        <div className="h-full rounded-full bg-status-running transition-[width] duration-300" style={{ width: `${Math.max(pct, 4)}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">{t.project.runningProgress(done, total)}</p>
    </div>
  );
}
