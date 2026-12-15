'use client';

import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/i18n/en';
import { ApiError, detailLines } from '@/lib/client-api';

/**
 * Confirm-then-delete for workspace items. A 409 "in use" answer stays in the dialog with the
 * monitors that block it, so the person knows what to change first.
 */
export function ConfirmDelete({
  open,
  title,
  body,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: string;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string[] | null>(null);
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      const lines = [e instanceof Error ? e.message : String(e)];
      if (e instanceof ApiError && e.status === 409) lines.push(t.workspace.deleteBlocked);
      else lines.push(...detailLines((e as { details?: unknown }).details));
      setError(lines);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setError(null);
          onCancel();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        {error ? (
          <div role="alert" className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-3 text-sm">
            {error.map((l, i) => (
              <p key={i} className={i === 0 ? 'font-semibold text-status-fail' : 'text-xs'}>
                {l}
              </p>
            ))}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {t.common.cancel}
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={busy || Boolean(error)}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t.common.delete}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
