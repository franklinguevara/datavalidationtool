'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/client-api';
import { formatCount, formatDateTime, formatDuration } from '@/lib/format';
import type { RunListItem } from '@/lib/repos/projects';

/**
 * Runs history (P2 §8.2): status (effective, with the original when different), sign-off marker,
 * filter "signed-off only", and multi-select + bulk delete for `report:delete`.
 */
export function RunsHistory({ basePath, runs, timezone, canDelete }: { basePath: string; runs: RunListItem[]; timezone: string; canDelete: boolean }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [signedOnly, setSignedOnly] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  if (!runs.length) return <p className="text-sm text-muted-foreground">No runs yet. Use Run now, or wait for the schedule.</p>;
  const shown = signedOnly ? runs.filter((r) => r.signedOff) : runs;
  const selectable = (r: RunListItem) => canDelete && r.status !== 'RUNNING';
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={signedOnly} onChange={(e) => setSignedOnly(e.target.checked)} />
          Signed-off runs only
        </label>
        {canDelete && selected.length > 0 ? (
          <Button size="sm" variant="destructive" onClick={() => setConfirming(true)}>
            Delete {selected.length} selected
          </Button>
        ) : null}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            {canDelete ? <TableHead className="w-8"><span className="sr-only">Select</span></TableHead> : null}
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
          {shown.map((r) => (
            <TableRow key={r.id}>
              {canDelete ? (
                <TableCell>
                  {selectable(r) ? (
                    <input type="checkbox" aria-label={`Select run of ${formatDateTime(r.startedAt, timezone)}`} checked={selected.includes(r.id)} onChange={() => toggle(r.id)} />
                  ) : null}
                </TableCell>
              ) : null}
              <TableCell className="text-sm whitespace-nowrap">{formatDateTime(r.startedAt, timezone)}</TableCell>
              <TableCell className="text-xs">{r.trigger === 'MANUAL' ? 'Manual' : 'Scheduled'}</TableCell>
              <TableCell>
                <span className="flex flex-wrap items-center gap-1">
                  <StatusBadge status={r.status} />
                  {r.signedOff ? <span className="rounded-full border border-status-pass/40 bg-status-pass-bg px-2 py-0.5 text-xs text-status-pass">✓ Signed off</span> : null}
                </span>
                {r.status !== r.rawStatus ? <p className="text-xs text-muted-foreground">Originally {r.rawStatus.toLowerCase()}</p> : null}
                {r.statusReason && <p className="mt-0.5 max-w-xs truncate text-xs text-muted-foreground" title={r.statusReason}>{r.statusReason}</p>}
              </TableCell>
              <TableCell className="text-sm">{r.status === 'RUNNING' ? 'In progress' : formatDuration(r.durationMs)}</TableCell>
              <TableCell className="text-right text-sm">{formatCount(r.checksPassed)}</TableCell>
              <TableCell className="text-right text-sm">{formatCount(r.checksFailed)}</TableCell>
              <TableCell className="text-right text-sm">{formatCount(r.checksErrored)}</TableCell>
              <TableCell className="text-right text-sm">{formatCount(r.defectsTotal)}</TableCell>
              <TableCell>
                {r.status !== 'SKIPPED' && (
                  <Link href={`${basePath}/runs/${r.id}`} className="text-sm underline underline-offset-4">
                    Report
                  </Link>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Dialog open={confirming} onOpenChange={(o) => { setConfirming(o); setTyped(''); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {selected.length} run report{selected.length === 1 ? '' : 's'}?</DialogTitle>
            <DialogDescription>They disappear from lists, views and exports. A System Admin can restore them for a limited time.</DialogDescription>
          </DialogHeader>
          <label className="space-y-1 text-sm">
            <span>
              Type <strong>delete</strong> to confirm
            </span>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || typed !== 'delete'}
              onClick={async () => {
                setBusy(true);
                try {
                  const r = await api<{ deleted: number }>('/api/runs/bulk-delete', { body: { runIds: selected } });
                  toast.success(`Deleted ${r.deleted} report${r.deleted === 1 ? '' : 's'}`);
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
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
