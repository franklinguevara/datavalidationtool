'use client';
import { useRouter } from 'next/navigation';
import { Fragment, useState } from 'react';
import { toast } from 'sonner';
import { CommentThread, useComments } from '@/components/Comments';
import { defectTypeLabel } from '@/components/DefectTable';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/client-api';
import { formatCount } from '@/lib/format';

export interface ReviewDefect {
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
}

function pairs(o: unknown): string | null {
  if (!o || typeof o !== 'object') return null;
  return Object.entries(o as Record<string, unknown>)
    .map(([k, v]) => `${k}=${v === null ? 'NULL' : String(v)}`)
    .join(', ');
}

function Value({ v }: { v: string | null }) {
  if (v === null) return <span className="italic text-muted-foreground">NULL</span>;
  if (v === '') return <span className="italic text-muted-foreground">(empty)</span>;
  return <span className="break-all whitespace-pre-wrap">{v}</span>;
}

type Selection = { defectIds: string[] } | { checkResultId: string; type: string };

/**
 * Interactive defect table (P2 §8.2): checkboxes + bulk accept / un-accept with a reason and the
 * "also accept in future runs" rule, per-defect comment threads, and the check's own thread.
 */
export function DefectReview({
  runId,
  checkResultId,
  checkName,
  defects,
  typeFilter,
  canAccept,
  canComment,
  finished,
}: {
  runId: string;
  checkResultId: string;
  checkName: string;
  defects: ReviewDefect[];
  typeFilter: string | null;
  canAccept: boolean;
  canComment: boolean;
  finished: boolean;
}) {
  const router = useRouter();
  const { comments, reload } = useComments(checkResultId);
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [accepting, setAccepting] = useState<Selection | null>(null);
  const [reason, setReason] = useState('');
  const [rule, setRule] = useState(false);
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState(false);
  const selectable = canAccept && finished;
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const refresh = () => {
    setSelected([]);
    router.refresh();
  };

  const unaccept = async (sel: Selection) => {
    setBusy(true);
    try {
      const r = await api<{ reopened: number }>(`/api/runs/${runId}/defects/unaccept`, { body: sel });
      toast.success(`Reopened ${r.reopened} defect${r.reopened === 1 ? '' : 's'}`);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {selectable ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Button size="sm" disabled={!selected.length} onClick={() => setAccepting({ defectIds: selected })}>
            Accept selected ({selected.length})
          </Button>
          <Button size="sm" variant="outline" disabled={!selected.length || busy} onClick={() => unaccept({ defectIds: selected })}>
            Un-accept selected
          </Button>
          {typeFilter ? (
            <Button size="sm" variant="outline" onClick={() => setAccepting({ checkResultId, type: typeFilter })}>
              Accept all “{defectTypeLabel(typeFilter)}” in this check
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground">Filter by type to accept all defects of one type.</span>
          )}
        </div>
      ) : null}

      {defects.length === 0 ? (
        <p className="text-sm text-muted-foreground">No defects match the filters.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              {selectable ? (
                <TableHead className="w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all defects on this page"
                    checked={selected.length === defects.length}
                    onChange={(e) => setSelected(e.target.checked ? defects.map((d) => d.id) : [])}
                  />
                </TableHead>
              ) : null}
              <TableHead>Type</TableHead>
              <TableHead>Key</TableHead>
              <TableHead>Column</TableHead>
              <TableHead>Source value</TableHead>
              <TableHead>Target value</TableHead>
              <TableHead className="text-right">Count</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Comments</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {defects.map((d) => {
              const key = pairs(d.key);
              const row = pairs(d.row);
              return (
                <Fragment key={d.id}>
                  <TableRow className="align-top">
                    {selectable ? (
                      <TableCell>
                        <input type="checkbox" aria-label="Select defect" checked={selected.includes(d.id)} onChange={() => toggle(d.id)} />
                      </TableCell>
                    ) : null}
                    <TableCell className="text-xs whitespace-nowrap">{defectTypeLabel(d.type)}</TableCell>
                    <TableCell className="max-w-xs font-mono text-xs break-all whitespace-normal">{key ?? (row ? <span title="Full row">row: {row}</span> : '—')}</TableCell>
                    <TableCell className="font-mono text-xs">{d.column ?? '—'}</TableCell>
                    <TableCell className="max-w-xs font-mono text-xs whitespace-normal">
                      <Value v={d.sourceValue} />
                    </TableCell>
                    <TableCell className="max-w-xs font-mono text-xs whitespace-normal">
                      <Value v={d.targetValue} />
                    </TableCell>
                    <TableCell className="text-right text-xs">{formatCount(d.count)}</TableCell>
                    <TableCell className="max-w-56 text-xs">
                      {d.status === 'ACCEPTED' ? (
                        <>
                          <span className="rounded-full border border-status-accepted/40 bg-status-accepted-bg px-2 py-0.5 text-status-accepted">≈ Accepted</span>
                          <p className="mt-1 text-muted-foreground">
                            {d.acceptedBy}
                            {d.acceptedAt ? `, ${new Date(d.acceptedAt).toLocaleDateString()}` : ''}
                          </p>
                          {d.acceptanceReason ? <p className="break-words">“{d.acceptanceReason}”</p> : null}
                        </>
                      ) : (
                        <span className="rounded-full border px-2 py-0.5">Open</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <button type="button" className="text-xs underline" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>
                        {d.comments ? `${d.comments} comment${d.comments === 1 ? '' : 's'}` : canComment ? 'Comment' : '—'}
                      </button>
                    </TableCell>
                  </TableRow>
                  {open === d.id ? (
                    <TableRow>
                      <TableCell colSpan={selectable ? 9 : 8} className="bg-muted/40">
                        {comments ? (
                          <CommentThread checkResultId={checkResultId} defectId={d.id} comments={comments} canComment={canComment} onChange={async () => { await reload(); router.refresh(); }} title="Comments on this defect" />
                        ) : (
                          <p className="text-xs text-muted-foreground">Loading…</p>
                        )}
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      )}

      <div className="rounded-lg border p-3">
        {comments ? (
          <CommentThread checkResultId={checkResultId} defectId={null} comments={comments} canComment={canComment} onChange={reload} title={`Comments on check ${checkName}`} />
        ) : (
          <p className="text-xs text-muted-foreground">Loading comments…</p>
        )}
      </div>

      <Dialog open={accepting !== null} onOpenChange={(o) => !o && setAccepting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Accept defects</DialogTitle>
            <DialogDescription>
              {accepting && 'defectIds' in accepting
                ? `${accepting.defectIds.length} selected defect${accepting.defectIds.length === 1 ? '' : 's'}`
                : `All “${typeFilter ? defectTypeLabel(typeFilter) : ''}” defects of check ${checkName}`}
              . Accepted defects count as agreed differences; when every defect of a check is accepted, it shows as Accepted.
            </DialogDescription>
          </DialogHeader>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Reason (at least 10 characters)</span>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={rule} onChange={(e) => setRule(e.target.checked)} />
            Also accept in future runs
          </label>
          {rule ? (
            <label className="space-y-1 text-sm">
              <span>Rule expires on (optional)</span>
              <Input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
            </label>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setAccepting(null)}>
              Cancel
            </Button>
            <Button
              disabled={busy || reason.trim().length < 10}
              onClick={async () => {
                if (!accepting) return;
                setBusy(true);
                try {
                  const r = await api<{ accepted: number; rules: number }>(`/api/runs/${runId}/defects/accept`, {
                    body: { ...accepting, reason, createRule: rule, ruleExpiresAt: rule && expires ? new Date(`${expires}T23:59:59Z`).toISOString() : null },
                  });
                  toast.success(`Accepted ${r.accepted} defect${r.accepted === 1 ? '' : 's'}${r.rules ? `; ${r.rules} rule${r.rules === 1 ? '' : 's'} created` : ''}`);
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
              }}
            >
              Accept
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
