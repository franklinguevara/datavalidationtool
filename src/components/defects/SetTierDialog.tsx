'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { NativeSelect } from '@/components/NativeSelect';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import type { RuleTier } from '@/lib/rules/tiers';

/** Tiers a person can set, worst first (Match is computed, never assigned: A2). */
const SETTABLE: readonly RuleTier[] = ['EXTREME', 'REVIEW', 'EXPECTED'];

/**
 * Set tier (SPEC_MONITORS_AND_RULES §8, §12.5): single or bulk, with a reason. Posts to the decisions API
 * (`POST /api/runs/:id/decisions`, §13), which records the signed-in user as the author and checks
 * `defect:setTier` again. Rendered only when the page says the actor may set tiers.
 */
export function SetTierDialog({
  runId,
  defectIds,
  onClose,
  onDone,
}: {
  runId: string;
  /** The differences to set; null = closed. */
  defectIds: string[] | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [tier, setTier] = useState<RuleTier>('EXPECTED');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const D = t.defects;
  const n = defectIds?.length ?? 0;

  async function save() {
    if (!defectIds) return;
    setBusy(true);
    try {
      await api(`/api/runs/${runId}/decisions`, { body: { defectIds, toTier: tier, reason: reason.trim() } });
      toast.success(D.setTierDone(n));
      setReason('');
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={defectIds !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{D.setTierTitle(n)}</DialogTitle>
          <DialogDescription>{D.setTierBody}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="set-tier-to" className="text-sm font-medium">
              {D.setTierTo}
            </label>
            <NativeSelect
              id="set-tier-to"
              value={tier}
              onChange={(e) => setTier(e.target.value as RuleTier)}
              className="w-48"
            >
              {SETTABLE.map((x) => (
                <option key={x} value={x}>
                  {t.tiers[x].label}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="set-tier-reason" className="text-sm font-medium">
              {D.setTierReason}
            </label>
            <p id="set-tier-reason-help" className="text-xs text-muted-foreground">
              {D.setTierReasonHelp}
            </p>
            <Textarea
              id="set-tier-reason"
              aria-describedby="set-tier-reason-help"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={2000}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button disabled={busy || reason.trim().length < 10} onClick={save}>
            {D.setTier}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
