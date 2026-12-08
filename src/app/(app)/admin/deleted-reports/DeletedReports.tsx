'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';

interface DeletedRun {
  id: string;
  status: string;
  startedAt: string;
  deletedAt: string;
  restorableUntil: string;
  restorable: boolean;
  deletedBy: string | null;
  project: { id: string; name: string; bu: { name: string; slug: string } };
}

export function DeletedReports({ runs, timezone }: { runs: DeletedRun[]; timezone: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  if (!runs.length) return <p className="text-sm text-muted-foreground">No deleted reports.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Business unit / project</TableHead>
          <TableHead>Run</TableHead>
          <TableHead>Deleted</TableHead>
          <TableHead>Restorable until</TableHead>
          <TableHead className="text-right">Action</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((r) => {
          const expired = !r.restorable;
          return (
            <TableRow key={r.id}>
              <TableCell className="text-sm">
                {r.project.bu.name} / <span className="font-medium">{r.project.name}</span>
              </TableCell>
              <TableCell className="text-sm">
                <StatusBadge status={r.status} /> {formatDateTime(r.startedAt, timezone)}
              </TableCell>
              <TableCell className="text-sm">
                {formatDateTime(r.deletedAt, timezone)}
                {r.deletedBy ? <p className="text-xs text-muted-foreground">by {r.deletedBy}</p> : null}
              </TableCell>
              <TableCell className="text-sm">{expired ? 'Waiting to be purged' : formatDateTime(r.restorableUntil, timezone)}</TableCell>
              <TableCell className="text-right">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={expired || busy === r.id}
                  onClick={async () => {
                    setBusy(r.id);
                    try {
                      await api(`/api/admin/runs/${r.id}/restore`, { body: {} });
                      toast.success('Report restored');
                      router.refresh();
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : String(e));
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  Restore
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
