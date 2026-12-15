'use client';

import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';
import { CAUSE_CATEGORIES, OPEN_TRIAGE_STATUSES } from '@/lib/validation/flow';

const O = t.flows.order;
const T = t.flows.triage;
const E = T.edit;

export interface TriageView {
  status: keyof typeof O.triageStatus;
  owner: { id: string; name: string } | null;
  causeCategory: string | null;
  notes: string | null;
  dueAt: string | null;
  openedAt: string;
  overdue: boolean;
  resolvedAt: string | null;
  resolvedBy: string | null;
  acceptedReason: string | null;
  resolvable: boolean;
}

/**
 * Order page triage panel (FH §6.1, §7). Everyone who sees the order sees the item; people with `triage:update`
 * set the owner, status, cause and notes, resolve it once a run shows the order fixed, or accept it with a reason.
 */
export function TriageEditor({ instanceId, triage, owners, canEdit, timezone }: { instanceId: string; triage: TriageView | null; owners: { id: string; name: string }[]; canEdit: boolean; timezone: string }) {
  const id = useId();
  const router = useRouter();
  const [owner, setOwner] = useState(triage?.owner?.id ?? '');
  const [status, setStatus] = useState<string>(triage?.status ?? 'OPEN');
  const [cause, setCause] = useState(triage?.causeCategory ?? '');
  const [notes, setNotes] = useState(triage?.notes ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<'save' | 'accept' | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!triage) return <p className="text-sm text-muted-foreground">{O.triageNone}</p>;
  const closed = !(OPEN_TRIAGE_STATUSES as readonly string[]).includes(triage.status);
  const time = (iso: string | null) => (iso ? formatDateTime(iso, timezone) : '—');

  async function send(body: Record<string, unknown>, kind: 'save' | 'accept') {
    setBusy(kind);
    setError(null);
    try {
      await api(`/api/flow-instances/${instanceId}/triage`, { method: 'PATCH', body });
      toast.success(E.saved);
      setReason('');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const facts = (
    <dl className="space-y-2 text-sm">
      <Fact label={E.statusLabel}>{O.triageStatus[triage.status]}</Fact>
      <Fact label={O.owner}>{triage.owner?.name ?? t.flows.board.unassigned}</Fact>
      <Fact label={O.cause}>{triage.causeCategory ? T.causes[triage.causeCategory as keyof typeof T.causes] : '—'}</Fact>
      <Fact label={E.opened}>{time(triage.openedAt)}</Fact>
      <Fact label={O.dueAt}>
        <span className={triage.overdue ? 'inline-flex items-center gap-1 font-medium text-status-fail' : ''}>
          {triage.overdue ? <AlertTriangle className="size-3.5" aria-hidden /> : null}
          {time(triage.dueAt)}
          {triage.overdue ? ` · ${T.overdue}` : ''}
        </span>
      </Fact>
      {triage.notes ? <Fact label={O.notes}>{triage.notes}</Fact> : null}
      {triage.status === 'ACCEPTED' && triage.resolvedAt ? <Fact label={E.reasonLabel}>{triage.acceptedReason}</Fact> : null}
    </dl>
  );
  const closedLine = triage.resolvedAt ? (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <CheckCircle2 className="mt-0.5 size-3.5 text-status-pass" aria-hidden />
      <span>
        {(triage.status === 'ACCEPTED' ? E.accepted : E.resolved)(triage.resolvedBy, time(triage.resolvedAt))}. {E.closedNote}
      </span>
    </p>
  ) : null;

  if (!canEdit || closed) {
    return (
      <div className="space-y-3">
        {facts}
        {closedLine}
        {!canEdit ? <p className="text-xs text-muted-foreground">{E.readOnly}</p> : null}
      </div>
    );
  }

  const ownerOptions = triage.owner && !owners.some((o) => o.id === triage.owner!.id) ? [triage.owner, ...owners] : owners;
  return (
    <div className="space-y-4">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const body: Record<string, unknown> = {};
          if (owner !== (triage.owner?.id ?? '')) body.ownerUserId = owner || null;
          if (status !== triage.status) body.status = status;
          if (cause !== (triage.causeCategory ?? '')) body.causeCategory = cause || null;
          if (notes !== (triage.notes ?? '')) body.notes = notes || null;
          if (Object.keys(body).length) void send(body, 'save');
        }}
      >
        <p className="text-xs text-muted-foreground">
          {O.dueAt}:{' '}
          <span className={triage.overdue ? 'font-medium text-status-fail' : ''}>
            {time(triage.dueAt)}
            {triage.overdue ? ` · ${T.overdue}` : ''}
          </span>
        </p>
        <Field label={O.owner} id={`${id}-owner`}>
          <NativeSelect id={`${id}-owner`} value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">{t.flows.board.unassigned}</option>
            {ownerOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label={E.statusLabel} id={`${id}-status`} hint={triage.resolvable ? T.readyHint : E.resolveBlocked}>
          <NativeSelect id={`${id}-status`} value={status} onChange={(e) => setStatus(e.target.value)}>
            {OPEN_TRIAGE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {O.triageStatus[s]}
              </option>
            ))}
            <option value="RESOLVED" disabled={!triage.resolvable}>
              {O.triageStatus.RESOLVED}
            </option>
          </NativeSelect>
        </Field>
        <Field label={O.cause} id={`${id}-cause`}>
          <NativeSelect id={`${id}-cause`} value={cause} onChange={(e) => setCause(e.target.value)}>
            <option value="">{T.noCause}</option>
            {CAUSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {T.causes[c]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label={O.notes} id={`${id}-notes`} hint={E.notesHint}>
          <Textarea id={`${id}-notes`} value={notes} maxLength={4000} rows={3} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <Button type="submit" disabled={busy !== null}>
          {busy === 'save' ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy === 'save' ? E.saving : E.save}
        </Button>
      </form>

      <form
        className="space-y-2 border-t pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send({ status: 'ACCEPTED', reason }, 'accept');
        }}
      >
        <h3 className="text-sm font-semibold">{E.acceptHeading}</h3>
        <p className="text-xs text-muted-foreground">{E.acceptIntro}</p>
        <Field label={E.reason} id={`${id}-reason`} hint={E.reasonHint}>
          <Textarea id={`${id}-reason`} value={reason} maxLength={1000} rows={2} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Button type="submit" variant="outline" disabled={busy !== null || reason.trim().length < 3}>
          {busy === 'accept' ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {E.accept}
        </Button>
      </form>
      {error ? (
        <p role="alert" className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-2 text-sm font-medium text-status-fail">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
