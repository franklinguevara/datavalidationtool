'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { SqlViewer } from '@/components/SqlViewer';
import { StatusBadge } from '@/components/status';
import { checkFlags } from '@/components/SqlFilePicker';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/client-api';
import type { ProjectDetail } from '@/lib/repos/projects';

type Check = ProjectDetail['checks'][number];

export function ChecksTable({ projectId, checks, sourceLabel, targetLabel }: { projectId: string; checks: Check[]; sourceLabel: string; targetLabel: string }) {
  const router = useRouter();
  const [viewing, setViewing] = useState<Check | null>(null);
  const [pending, setPending] = useState<Record<string, boolean>>({});

  async function toggle(c: Check, enabled: boolean) {
    setPending((p) => ({ ...p, [c.id]: true }));
    try {
      await api(`/api/projects/${projectId}/checks/${c.id}`, { method: 'PATCH', body: { disabled: !enabled } });
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setPending((p) => ({ ...p, [c.id]: false }));
    }
  }

  if (!checks.length) return <p className="text-sm text-muted-foreground">No checks. Upload a queries file on the source database.</p>;

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Check</TableHead>
            <TableHead>Description</TableHead>
            <TableHead>Key</TableHead>
            <TableHead>Options</TableHead>
            <TableHead>Latest run</TableHead>
            <TableHead>Enabled</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {checks.map((c) => (
            <TableRow key={c.id} className={c.disabled ? 'bg-surface-sunken/60' : undefined}>
              <TableCell>
                <button type="button" className="font-mono text-sm font-medium text-brand hover:underline" onClick={() => setViewing(c)}>
                  {c.name}
                </button>
                {c.disabled ? <span className="ml-2 rounded-sm bg-surface-sunken px-1.5 py-0.5 text-xs text-muted-foreground">Disabled</span> : null}
              </TableCell>
              <TableCell className="max-w-xs truncate text-sm text-muted-foreground">{c.description ?? '—'}</TableCell>
              <TableCell className="font-mono text-xs">{c.keyColumns.join(', ') || '—'}</TableCell>
              <TableCell className="text-xs">{checkFlags({ ...c, disabled: false }).join(' · ') || '—'}</TableCell>
              <TableCell>
                <StatusBadge status={c.lastStatus} />
              </TableCell>
              <TableCell>
                <Switch
                  checked={!c.disabled}
                  disabled={pending[c.id]}
                  aria-label={`Enable check ${c.name}`}
                  onCheckedChange={(v) => toggle(c, v)}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Dialog open={viewing !== null} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-6xl">
          {viewing && (
            <>
              <DialogHeader>
                <DialogTitle className="font-mono">{viewing.name}</DialogTitle>
                {viewing.description && <DialogDescription>{viewing.description}</DialogDescription>}
              </DialogHeader>
              <div className="grid gap-3 lg:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-semibold text-muted-foreground uppercase">Source · {sourceLabel}</p>
                  <SqlViewer sql={viewing.sourceSql} className="max-h-[60vh]" />
                </div>
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-semibold text-muted-foreground uppercase">Target · {targetLabel}</p>
                  <SqlViewer sql={viewing.targetSql} className="max-h-[60vh]" />
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
