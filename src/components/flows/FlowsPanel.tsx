'use client';

import { Loader2, Plus, Workflow } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { EmptyState } from '@/components/states/EmptyState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { t } from '@/i18n/en';
import { api, detailLines } from '@/lib/client-api';
import { formatRelative } from '@/lib/format';
import { flowTemplate } from './example';

const W = t.workspace;
const F = t.flows.panel;
const FLOW_ID = /^[a-z][a-z0-9_]{0,62}$/;

export interface FlowRow {
  id: string;
  name: string;
  label: string;
  stages: number;
  version: number;
  updatedAt: string;
  usedBy: { id: string; name: string }[];
}

/** Flows tab (FH §7): flow id and label, stages, version, monitors using each; "New flow" starts from a template. */
export function FlowsPanel({ projectId, flows, basePath, canManage }: { projectId: string; flows: FlowRow[]; basePath: string; canManage: boolean }) {
  const [creating, setCreating] = useState(false);
  const now = new Date();
  const add = canManage ? (
    <Button onClick={() => setCreating(true)}>
      <Plus aria-hidden />
      {F.add}
    </Button>
  ) : null;
  return (
    <section aria-labelledby="flows-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="flows-heading" className="text-lg font-semibold">
            {F.title}
          </h2>
          <p className="text-sm text-muted-foreground">{F.intro}</p>
        </div>
        {add}
      </div>
      {flows.length === 0 ? (
        <EmptyState Icon={Workflow} title={F.empty} action={add}>
          {F.emptyBody}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{F.name}</TableHead>
                <TableHead className="text-right">{F.stages}</TableHead>
                <TableHead>{F.version}</TableHead>
                <TableHead>{W.usedByList}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {flows.map((f) => (
                <TableRow key={f.id}>
                  <TableCell className="align-top">
                    <Link href={`${basePath}/flows/${f.id}`} className="font-medium text-brand hover:underline" aria-label={F.open(f.label)}>
                      {f.label}
                    </Link>
                    <p className="font-mono text-xs text-muted-foreground">{f.name}</p>
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums">{f.stages}</TableCell>
                  <TableCell className="align-top text-sm whitespace-nowrap">
                    {t.flows.editor.versionN(f.version)} <span className="text-muted-foreground">· {formatRelative(new Date(f.updatedAt), now)}</span>
                  </TableCell>
                  <TableCell className="align-top text-sm">{f.usedBy.length ? f.usedBy.map((m) => m.name).join(', ') : <span className="text-muted-foreground">{W.usedBy(0)}</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Sheet open={creating} onOpenChange={setCreating}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">{creating ? <NewFlow projectId={projectId} basePath={basePath} onDone={() => setCreating(false)} /> : null}</SheetContent>
      </Sheet>
    </section>
  );
}

function NewFlow({ projectId, basePath, onDone }: { projectId: string; basePath: string; onDone: () => void }) {
  const router = useRouter();
  const id = useId();
  const [flowId, setFlowId] = useState('');
  const [label, setLabel] = useState('');
  const [start, setStart] = useState<'example' | 'blank'>('example');
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string[] | null>(null);
  const idError = FLOW_ID.test(flowId) ? undefined : F.flowIdInvalid;

  async function create() {
    setAttempted(true);
    if (idError || !label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>(`/api/projects/${projectId}/flows`, { body: { yaml: flowTemplate(start, flowId, label.trim()) } });
      toast.success(F.created);
      onDone();
      router.push(`${basePath}/flows/${r.id}`);
    } catch (e) {
      const d = (e as { details?: { errors?: { message: string }[] } }).details;
      setError([e instanceof Error ? e.message : String(e), ...(d?.errors ? d.errors.map((x) => x.message) : detailLines(d))]);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SheetHeader className="px-6 pt-6">
        <SheetTitle>{F.newTitle}</SheetTitle>
        <SheetDescription>{F.intro}</SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-6 pb-6">
        <Field label={F.flowId} id={`${id}-fid`} required hint={F.flowIdHint} error={attempted ? idError : undefined}>
          <Input id={`${id}-fid`} value={flowId} maxLength={63} className="font-mono" onChange={(e) => setFlowId(e.target.value)} autoComplete="off" />
        </Field>
        <Field label={F.label} id={`${id}-label`} required hint={F.labelHint} error={attempted && !label.trim() ? t.form.required : undefined}>
          <Input id={`${id}-label`} value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{F.startFrom}</legend>
          {(['example', 'blank'] as const).map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="radio" name={`${id}-start`} value={k} checked={start === k} onChange={() => setStart(k)} />
              {k === 'example' ? F.startExample : F.startBlank}
            </label>
          ))}
        </fieldset>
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
        <Button onClick={create} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {F.create}
        </Button>
      </SheetFooter>
    </>
  );
}
