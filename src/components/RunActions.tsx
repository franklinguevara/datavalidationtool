'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/client-api';

/** Sign off / revoke (P2 §5.2) and delete (P2 §5.3) for one run report. Shown only with the matching permission. */
export function RunActions({
  runId,
  status,
  signedOff,
  canSignOff,
  canRevoke,
  canDelete,
  afterDelete,
}: {
  runId: string;
  status: string;
  signedOff: boolean;
  canSignOff: boolean;
  canRevoke: boolean;
  canDelete: boolean;
  afterDelete: string;
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<'sign' | 'revoke' | 'delete' | null>(null);
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const finished = status !== 'RUNNING';
  const act = async (fn: () => Promise<unknown>, ok: string, then?: () => void) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      setDialog(null);
      if (then) then();
      else router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {canSignOff && finished && !signedOff ? <Button variant="outline" onClick={() => setDialog('sign')}>Sign off this run</Button> : null}
      {canRevoke && signedOff ? <Button variant="outline" onClick={() => setDialog('revoke')}>Revoke sign-off</Button> : null}
      {canDelete && finished ? <Button variant="ghost" onClick={() => setDialog('delete')}>Delete report</Button> : null}

      <Dialog open={dialog === 'sign'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sign off this run</DialogTitle>
            <DialogDescription>Your name, the time and this note are shown on the report and in exports.</DialogDescription>
          </DialogHeader>
          <label className="space-y-1 text-sm">
            <span className="font-medium">Note</span>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          </label>
          {status === 'FAILED' ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />I confirm the open defects are understood.
            </label>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              disabled={busy || note.trim().length < 3 || (status === 'FAILED' && !confirm)}
              onClick={() => act(() => api(`/api/runs/${runId}/sign-off`, { body: { note, confirmOpenDefects: confirm } }), 'Run signed off')}
            >
              Sign off
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'revoke'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke the sign-off?</DialogTitle>
            <DialogDescription>The run can be signed off again afterwards. Both actions are recorded in the audit log.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => act(() => api(`/api/runs/${runId}/sign-off`, { method: 'DELETE' }), 'Sign-off revoked')}>
              Revoke
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'delete'} onOpenChange={(o) => { if (!o) { setDialog(null); setTyped(''); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this run report?</DialogTitle>
            <DialogDescription>It disappears from lists, views and exports. A System Admin can restore it for a limited time.</DialogDescription>
          </DialogHeader>
          <label className="space-y-1 text-sm">
            <span>
              Type <strong>delete</strong> to confirm
            </span>
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || typed !== 'delete'}
              onClick={() => act(() => api(`/api/runs/${runId}`, { method: 'DELETE' }), 'Report deleted', () => { router.push(afterDelete); router.refresh(); })}
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
