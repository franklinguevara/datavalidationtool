'use client';

import { CheckCircle2, Loader2, Pencil, Plus, Trash2, Unplug, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ConnectionForm, storedTest, type LastTest } from '@/components/ConnectionForm';
import { EngineTag } from '@/components/EngineTag';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { EmptyState } from '@/components/states/EmptyState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { t } from '@/i18n/en';
import { api, detailLines } from '@/lib/client-api';
import { emptyConnectionState, savedSecretsFromDto, stateFromDto, toConnectionPayload, validateConnectionForm, type ConnectionFormState } from '@/lib/connection-form';
import { connectionTarget, formatRelative } from '@/lib/format';
import type { ConnectionDto } from '@/lib/projects/dto';
import { ConfirmDelete } from './ConfirmDelete';

const W = t.workspace;
const C = W.connections;

export type WorkspaceConnection = ConnectionDto & { usedBy: { id: string; name: string }[] };
interface Slots {
  limit: number;
  inUse: { slot: number; label: string | null; checkName: string | null; since: string | null }[];
  waiting: number;
}

/**
 * Connections tab (MR §12.2): name, engine, host/db, used by, live slots, last test. Add and edit open the
 * Phase 1 connection form in a side sheet, plus the workspace name and "queries at once" (1–3).
 */
export function ConnectionsPanel({
  projectId,
  buId,
  connections,
  canManage,
  maxConcurrency,
  monitorsPath,
}: {
  projectId: string;
  buId: string;
  connections: WorkspaceConnection[];
  canManage: boolean;
  /** DVT_MAX_CONNECTION_CONCURRENCY: the highest choice offered. */
  maxConcurrency: number;
  /** Monitor pages live at `${monitorsPath}/:id`. */
  monitorsPath: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<WorkspaceConnection | 'new' | null>(null);
  const [deleting, setDeleting] = useState<WorkspaceConnection | null>(null);
  const slots = useLiveSlots(connections.map((c) => c.id));
  const now = new Date();

  return (
    <section aria-labelledby="connections-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="connections-heading" className="text-lg font-semibold">
            {C.title}
          </h2>
          <p className="text-sm text-muted-foreground">{C.intro}</p>
        </div>
        {canManage ? (
          <Button onClick={() => setEditing('new')}>
            <Plus aria-hidden />
            {C.add}
          </Button>
        ) : null}
      </div>

      {connections.length === 0 ? (
        <EmptyState
          Icon={Unplug}
          title={C.empty}
          action={
            canManage ? (
              <Button onClick={() => setEditing('new')}>
                <Plus aria-hidden />
                {C.add}
              </Button>
            ) : null
          }
        >
          {C.emptyBody}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{C.name}</TableHead>
                <TableHead>{C.target}</TableHead>
                <TableHead>{W.usedByList}</TableHead>
                <TableHead>{C.slots}</TableHead>
                <TableHead>{C.lastTest}</TableHead>
                {canManage ? <TableHead className="w-24 text-right"><span className="sr-only">{t.common.edit}</span></TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {connections.map((c) => {
                const name = c.name ?? c.label;
                const s = slots[c.id];
                return (
                  <TableRow key={c.id}>
                    <TableCell className="align-top">
                      <p className="flex items-center gap-2 font-medium">
                        <EngineTag engine={c.engine} />
                        {name}
                      </p>
                      {c.label !== name ? <p className="text-xs text-muted-foreground">{c.label}</p> : null}
                    </TableCell>
                    <TableCell className="align-top font-mono text-xs">{connectionTarget(c)}</TableCell>
                    <TableCell className="align-top text-sm">
                      {c.usedBy.length ? (
                        <ul className="space-y-0.5">
                          {c.usedBy.map((m) => (
                            <li key={m.id}>
                              <a href={`${monitorsPath}/${m.id}`} className="text-brand hover:underline">
                                {m.name}
                              </a>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-muted-foreground">{W.usedBy(0)}</span>
                      )}
                    </TableCell>
                    <TableCell className="align-top text-sm tabular-nums">
                      <SlotsCell slots={s} limit={c.maxConcurrentQueries} />
                    </TableCell>
                    <TableCell className="align-top text-sm">
                      {c.lastTestedAt ? (
                        <span className="inline-flex items-center gap-1" title={c.lastTestMessage ?? undefined}>
                          {c.lastTestOk ? <CheckCircle2 className="size-4 text-status-pass" aria-hidden /> : <XCircle className="size-4 text-status-fail" aria-hidden />}
                          {c.lastTestOk ? C.testOk : C.testFailed}
                          <span className="text-muted-foreground">· {formatRelative(new Date(c.lastTestedAt), now)}</span>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{C.neverTested}</span>
                      )}
                    </TableCell>
                    {canManage ? (
                      <TableCell className="text-right align-top whitespace-nowrap">
                        <Button variant="ghost" size="icon-sm" aria-label={C.edit(name)} onClick={() => setEditing(c)}>
                          <Pencil aria-hidden />
                        </Button>
                        <Button variant="ghost" size="icon-sm" aria-label={C.remove(name)} onClick={() => setDeleting(c)}>
                          <Trash2 aria-hidden />
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <Sheet open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {editing ? (
            <ConnectionSheet
              key={editing === 'new' ? 'new' : editing.id}
              projectId={projectId}
              buId={buId}
              connection={editing === 'new' ? null : editing}
              maxConcurrency={maxConcurrency}
              onDone={() => setEditing(null)}
            />
          ) : null}
        </SheetContent>
      </Sheet>

      <ConfirmDelete
        open={deleting !== null}
        title={C.deleteTitle(deleting?.name ?? deleting?.label ?? '')}
        body={C.deleteBody}
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          await api(`/api/connections/${deleting!.id}`, { method: 'DELETE' });
          toast.success(C.deleted);
          setDeleting(null);
          router.refresh();
        }}
      />
    </section>
  );
}

function SlotsCell({ slots, limit }: { slots: Slots | undefined; limit: number }) {
  const inUse = slots?.inUse.length ?? 0;
  return (
    <div>
      <p>
        {C.slotsLive(inUse, slots?.limit ?? limit)}
        {inUse > 0 ? <span className="ml-1 rounded-sm bg-status-running-bg px-1 text-xs font-medium text-status-running">{C.inUseNow}</span> : null}
      </p>
      {slots && slots.waiting > 0 ? <p className="text-xs text-muted-foreground">{C.waiting(slots.waiting)}</p> : null}
      {slots?.inUse.length ? (
        <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
          {slots.inUse.map((s) => (
            <li key={s.slot}>
              {s.label ?? '—'}
              {s.checkName ? ` · ${s.checkName}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Polls each connection's live slots every 10 s while the tab is open (MR §3 "2 of 3 in use"). */
function useLiveSlots(ids: string[]): Record<string, Slots> {
  const [slots, setSlots] = useState<Record<string, Slots>>({});
  const key = ids.join(',');
  useEffect(() => {
    if (!key) return;
    let stop = false;
    const load = async () => {
      const entries = await Promise.all(
        key.split(',').map(async (id) => {
          try {
            return [id, await api<Slots>(`/api/connections/${id}/slots`)] as const;
          } catch {
            return null;
          }
        }),
      );
      if (!stop) setSlots(Object.fromEntries(entries.filter((e): e is readonly [string, Slots] => e !== null)));
    };
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 10_000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [key]);
  return slots;
}

function ConnectionSheet({
  projectId,
  buId,
  connection,
  maxConcurrency,
  onDone,
}: {
  projectId: string;
  buId: string;
  connection: WorkspaceConnection | null;
  maxConcurrency: number;
  onDone: () => void;
}) {
  const router = useRouter();
  const id = useId();
  const saved = useMemo(() => savedSecretsFromDto(connection), [connection]);
  const [name, setName] = useState(connection?.name ?? connection?.label ?? '');
  const [max, setMax] = useState(String(Math.min(connection?.maxConcurrentQueries ?? maxConcurrency, maxConcurrency)));
  const [form, setForm] = useState<ConnectionFormState>(() => (connection ? stateFromDto(connection) : emptyConnectionState(null)));
  const [lastTest, setLastTest] = useState<LastTest>(null);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string[] | null>(null);
  const errors = useMemo(() => {
    const e = validateConnectionForm({ ...form, label: form.label || name }, saved);
    if (!name.trim()) e.name = t.form.required;
    return e;
  }, [form, saved, name]);

  async function save() {
    setShowErrors(true);
    setError(null);
    if (Object.keys(errors).length) return;
    setSaving(true);
    try {
      const body = {
        name: name.trim(),
        maxConcurrentQueries: Number(max),
        connection: toConnectionPayload({ ...form, label: form.label || name.trim() }),
        lastTest: storedTest(lastTest),
      };
      if (connection) await api(`/api/connections/${connection.id}`, { method: 'PUT', body });
      else await api(`/api/projects/${projectId}/connections`, { body });
      toast.success(C.saved);
      onDone();
      router.refresh();
    } catch (e) {
      setError([e instanceof Error ? e.message : String(e), ...detailLines((e as { details?: unknown }).details)]);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <SheetHeader className="px-6 pt-6">
        <SheetTitle>{connection ? C.editTitle : C.newTitle}</SheetTitle>
        <SheetDescription>{connection ? C.sheetIntro : C.emptyBody}</SheetDescription>
      </SheetHeader>
      <div className="space-y-6 px-6 pb-6">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <Field label={C.name} id={`${id}-name`} required hint={C.nameHint} error={showErrors ? errors.name : undefined}>
            <Input id={`${id}-name`} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-invalid={showErrors && Boolean(errors.name)} />
          </Field>
          <Field label={C.slots} id={`${id}-max`} hint={C.slotsHint}>
            <NativeSelect id={`${id}-max`} value={max} onChange={(e) => setMax(e.target.value)}>
              {Array.from({ length: maxConcurrency }, (_, i) => String(i + 1)).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <ConnectionForm
          role={connection?.role ?? 'SOURCE'}
          value={form}
          onChange={setForm}
          errors={errors}
          showErrors={showErrors}
          saved={saved}
          connectionId={connection?.id}
          buId={buId}
          lastTest={lastTest}
          onTested={setLastTest}
        />
        {error ? (
          <div role="alert" className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-3 text-sm">
            {error.map((l, i) => (
              <p key={i} className={i === 0 ? 'font-semibold text-status-fail' : 'text-xs'}>
                {l}
              </p>
            ))}
          </div>
        ) : null}
      </div>
      <SheetFooter className="sticky bottom-0 flex-row justify-end gap-2 border-t bg-surface px-6 py-4">
        <Button variant="outline" onClick={onDone}>
          {t.common.cancel}
        </Button>
        <Button onClick={save} disabled={saving}>
          {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {saving ? C.saving : C.save}
        </Button>
      </SheetFooter>
    </>
  );
}
