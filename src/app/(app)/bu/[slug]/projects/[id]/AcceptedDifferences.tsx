'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { defectTypeLabel } from '@/components/DefectTable';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/client-api';

interface Rule {
  id: string;
  checkName: string;
  defectType: string;
  key: unknown;
  column: string | null;
  reason: string;
  enabled: boolean;
  expiresAt: string | null;
  expired: boolean;
  createdBy: string;
  createdAt: string;
}

const keyText = (k: unknown) =>
  k && typeof k === 'object'
    ? Object.entries(k as Record<string, unknown>)
        .map(([a, b]) => `${a}=${b === null ? 'NULL' : String(b)}`)
        .join(', ')
    : 'Any key';

/** "Accepted differences" (P2 §5.2, A5): acceptance rules applied to new runs; disable or delete with `defect:accept`. */
export function AcceptedDifferences({ projectId, rules, canManage }: { projectId: string; rules: Rule[]; canManage: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (!rules.length) {
    return <p className="text-sm text-muted-foreground">No accepted differences. Accept defects in a run report and tick “Also accept in future runs” to add one.</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Check</TableHead>
          <TableHead>Defect</TableHead>
          <TableHead>Reason</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Created</TableHead>
          {canManage ? <TableHead className="text-right">Actions</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rules.map((r) => (
          <TableRow key={r.id} className="align-top">
            <TableCell className="font-mono text-xs">{r.checkName}</TableCell>
            <TableCell className="text-xs">
              {defectTypeLabel(r.defectType)}
              <p className="text-muted-foreground">
                {keyText(r.key)}
                {r.column ? ` · column ${r.column}` : ''}
              </p>
            </TableCell>
            <TableCell className="max-w-xs text-xs break-words">{r.reason}</TableCell>
            <TableCell className="text-xs">
              {r.expired ? 'Expired' : r.enabled ? 'Active' : 'Disabled'}
              {r.expiresAt ? <p className="text-muted-foreground">until {new Date(r.expiresAt).toLocaleDateString()}</p> : null}
            </TableCell>
            <TableCell className="text-xs">
              {r.createdBy}
              <p className="text-muted-foreground">{new Date(r.createdAt).toLocaleDateString()}</p>
            </TableCell>
            {canManage ? (
              <TableCell className="space-x-1 text-right whitespace-nowrap">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => api(`/api/projects/${projectId}/acceptance-rules/${r.id}`, { method: 'PATCH', body: { enabled: !r.enabled } }), r.enabled ? 'Rule disabled' : 'Rule enabled')}>
                  {r.enabled ? 'Disable' : 'Enable'}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(() => api(`/api/projects/${projectId}/acceptance-rules/${r.id}`, { method: 'DELETE' }), 'Rule deleted')}>
                  Delete
                </Button>
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
