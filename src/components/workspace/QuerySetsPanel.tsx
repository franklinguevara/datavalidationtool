'use client';

import { FileCode2, Loader2, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { SqlFilePicker } from '@/components/SqlFilePicker';
import { EmptyState } from '@/components/states/EmptyState';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import type { SqlFileValue } from '@/lib/api-types';
import { api, detailLines } from '@/lib/client-api';
import { formatRelative } from '@/lib/format';

const W = t.workspace;
const Q = W.querySets;

export interface QuerySetRow {
  id: string;
  name: string;
  description: string | null;
  sourceFileName: string;
  targetFileName: string | null;
  version: number;
  updatedAt: string;
  checkCount: number;
  usedBy: { id: string; name: string }[];
}

/** Query sets tab (MR §12.2): name, files, check count, version, used by; "New query set" uploads files. */
export function QuerySetsPanel({ projectId, querySets, basePath, canManage }: { projectId: string; querySets: QuerySetRow[]; basePath: string; canManage: boolean }) {
  const [creating, setCreating] = useState(false);
  const now = new Date();
  const add = canManage ? (
    <Button onClick={() => setCreating(true)}>
      <Plus aria-hidden />
      {Q.add}
    </Button>
  ) : null;
  return (
    <section aria-labelledby="query-sets-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="query-sets-heading" className="text-lg font-semibold">
            {Q.title}
          </h2>
          <p className="text-sm text-muted-foreground">{Q.intro}</p>
        </div>
        {add}
      </div>
      {querySets.length === 0 ? (
        <EmptyState Icon={FileCode2} title={Q.empty} action={add}>
          {Q.emptyBody}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{Q.name}</TableHead>
                <TableHead>{Q.files}</TableHead>
                <TableHead className="text-right">{Q.checks}</TableHead>
                <TableHead>{Q.version}</TableHead>
                <TableHead>{W.usedByList}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {querySets.map((q) => (
                <TableRow key={q.id}>
                  <TableCell className="align-top">
                    <Link href={`${basePath}/query-sets/${q.id}`} className="font-medium text-brand hover:underline" aria-label={Q.open(q.name)}>
                      {q.name}
                    </Link>
                    {q.description ? <p className="line-clamp-2 text-xs text-muted-foreground">{q.description}</p> : null}
                  </TableCell>
                  <TableCell className="align-top font-mono text-xs">
                    <p>{q.sourceFileName}</p>
                    <p className="text-muted-foreground">{q.targetFileName ?? Q.sameFile}</p>
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums">{q.checkCount}</TableCell>
                  <TableCell className="align-top text-sm whitespace-nowrap">
                    {Q.versionN(q.version)} <span className="text-muted-foreground">· {formatRelative(new Date(q.updatedAt), now)}</span>
                  </TableCell>
                  <TableCell className="align-top text-sm">{q.usedBy.length ? q.usedBy.map((m) => m.name).join(', ') : <span className="text-muted-foreground">{W.usedBy(0)}</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Sheet open={creating} onOpenChange={setCreating}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">{creating ? <NewQuerySet projectId={projectId} basePath={basePath} onDone={() => setCreating(false)} /> : null}</SheetContent>
      </Sheet>
    </section>
  );
}

function NewQuerySet({ projectId, basePath, onDone }: { projectId: string; basePath: string; onDone: () => void }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState<SqlFileValue | null>(null);
  const [target, setTarget] = useState<SqlFileValue | null>(null);
  const [same, setSame] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string[] | null>(null);
  const missing = !name.trim() || !source || (!same && !target);

  async function create() {
    setShowErrors(true);
    setError(null);
    if (missing) return;
    setBusy(true);
    try {
      const r = await api<{ id: string }>(`/api/projects/${projectId}/query-sets`, {
        body: { name: name.trim(), description: description.trim() || null, sourceFile: source, targetFile: same ? null : target },
      });
      toast.success(Q.created);
      onDone();
      router.push(`${basePath}/query-sets/${r.id}`);
    } catch (e) {
      setError([e instanceof Error ? e.message : String(e), ...detailLines((e as { details?: unknown }).details)]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader className="px-6 pt-6">
        <SheetTitle>{Q.newTitle}</SheetTitle>
        <SheetDescription>{Q.intro}</SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-6 pb-6">
        <Field label={Q.name} id={`${id}-name`} required error={showErrors && !name.trim() ? t.form.required : undefined}>
          <Input id={`${id}-name`} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={Q.description} id={`${id}-desc`}>
          <Textarea id={`${id}-desc`} value={description} maxLength={2000} rows={2} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <SqlFilePicker label={Q.sourceFile} value={source} onChange={setSource} error={showErrors && !source ? t.form.required : undefined} />
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={same} onCheckedChange={(v) => setSame(Boolean(v))} className="mt-0.5" />
          <span className="font-medium">{Q.useSameFile}</span>
        </label>
        {!same ? <SqlFilePicker label={Q.targetFile} value={target} onChange={setTarget} error={showErrors && !target ? t.form.required : undefined} /> : null}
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
          {busy ? Q.creating : Q.create}
        </Button>
      </SheetFooter>
    </>
  );
}
