'use client';
import { MoreHorizontal, ShieldCheck, Trash2, Undo2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';

const a = t.report.actions;

/**
 * Sign off / revoke (P2 §5.2) and delete (P2 §5.3) for one run report, shown only with the matching
 * permission. Sign off is a button; revoke and delete live in the overflow menu (§6.3, §6.5).
 */
export function RunActions({
  runId,
  status,
  signedOff,
  canSignOff,
  canRevoke,
  canDelete,
  afterDelete,
  when,
}: {
  runId: string;
  status: string;
  signedOff: boolean;
  canSignOff: boolean;
  canRevoke: boolean;
  canDelete: boolean;
  afterDelete: string;
  /** Run start time, to name the report in the delete confirmation. */
  when: string;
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
      {canSignOff && finished && !signedOff ? (
        <Button onClick={() => setDialog('sign')}>
          <ShieldCheck aria-hidden />
          {a.signOff}
        </Button>
      ) : null}
      {(canRevoke && signedOff) || (canDelete && finished) ? (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label={t.common.more} title={t.common.more} />}>
            <MoreHorizontal aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {canRevoke && signedOff ? (
              <DropdownMenuItem onClick={() => setDialog('revoke')}>
                <Undo2 aria-hidden />
                {a.revoke}
              </DropdownMenuItem>
            ) : null}
            {canDelete && finished ? (
              <DropdownMenuItem variant="destructive" onClick={() => setDialog('delete')}>
                <Trash2 aria-hidden />
                {a.deleteReport}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      <Dialog open={dialog === 'sign'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{a.signOffTitle}</DialogTitle>
            <DialogDescription>{a.signOffBody}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="signoff-note" className="text-sm font-medium">
              {a.note}
            </label>
            <Textarea id="signoff-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          </div>
          {status === 'FAILED' || status === 'NEEDS_REVIEW' ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />{a.confirmOpen}
            </label>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              {t.common.cancel}
            </Button>
            <Button
              disabled={busy || note.trim().length < 3 || ((status === 'FAILED' || status === 'NEEDS_REVIEW') && !confirm)}
              onClick={() => act(() => api(`/api/runs/${runId}/sign-off`, { body: { note, confirmOpenDefects: confirm } }), a.signedOffToast)}
            >
              {a.signOff}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'revoke'} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{a.revokeTitle}</DialogTitle>
            <DialogDescription>{a.revokeBody}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              {t.common.cancel}
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => act(() => api(`/api/runs/${runId}/sign-off`, { method: 'DELETE' }), a.revoked)}>
              {a.revoke}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === 'delete'} onOpenChange={(o) => { if (!o) { setDialog(null); setTyped(''); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{a.deleteTitle(when)}</DialogTitle>
            <DialogDescription>{a.deleteBody}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="delete-confirm" className="text-sm font-medium">
              {a.typeToConfirm}
            </label>
            <Input id="delete-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={busy || typed !== 'delete'}
              onClick={() => act(() => api(`/api/runs/${runId}`, { method: 'DELETE' }), a.deleted, () => { router.push(afterDelete); router.refresh(); })}
            >
              {a.deleteReport}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
