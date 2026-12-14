'use client';

import { ListChecks, Loader2, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { EXAMPLE_RULE_SET, STARTER_RULE_SET } from '@/components/rules/example';
import { Field } from '@/components/forms/Field';
import { EmptyState } from '@/components/states/EmptyState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api, detailLines } from '@/lib/client-api';
import { formatRelative } from '@/lib/format';

const W = t.workspace;
const R = W.ruleSets;

export interface RuleSetRow {
  id: string;
  name: string;
  description: string | null;
  version: number;
  rules: number;
  updatedAt: string;
  usedBy: { id: string; name: string }[];
}

/** Rule sets tab (MR §12.2): name, rules, version, used by; "New rule set" starts from the example or blank. */
export function RuleSetsPanel({ projectId, ruleSets, basePath, canManage }: { projectId: string; ruleSets: RuleSetRow[]; basePath: string; canManage: boolean }) {
  const [creating, setCreating] = useState(false);
  const now = new Date();
  const add = canManage ? (
    <Button onClick={() => setCreating(true)}>
      <Plus aria-hidden />
      {R.add}
    </Button>
  ) : null;
  return (
    <section aria-labelledby="rule-sets-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="rule-sets-heading" className="text-lg font-semibold">
            {R.title}
          </h2>
          <p className="text-sm text-muted-foreground">{R.intro}</p>
        </div>
        {add}
      </div>
      {ruleSets.length === 0 ? (
        <EmptyState Icon={ListChecks} title={R.empty} action={add}>
          {R.emptyBody}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{R.name}</TableHead>
                <TableHead className="text-right">{R.rules}</TableHead>
                <TableHead>{W.querySets.version}</TableHead>
                <TableHead>{W.usedByList}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ruleSets.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="align-top">
                    <Link href={`${basePath}/rule-sets/${r.id}`} className="font-medium text-brand hover:underline" aria-label={R.open(r.name)}>
                      {r.name}
                    </Link>
                    {r.description ? <p className="line-clamp-2 text-xs text-muted-foreground">{r.description}</p> : null}
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums">{r.rules}</TableCell>
                  <TableCell className="align-top text-sm whitespace-nowrap">
                    {R.versionN(r.version)} <span className="text-muted-foreground">· {formatRelative(new Date(r.updatedAt), now)}</span>
                  </TableCell>
                  <TableCell className="align-top text-sm">{r.usedBy.length ? r.usedBy.map((m) => m.name).join(', ') : <span className="text-muted-foreground">{W.usedBy(0)}</span>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Sheet open={creating} onOpenChange={setCreating}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">{creating ? <NewRuleSet projectId={projectId} basePath={basePath} onDone={() => setCreating(false)} /> : null}</SheetContent>
      </Sheet>
    </section>
  );
}

function NewRuleSet({ projectId, basePath, onDone }: { projectId: string; basePath: string; onDone: () => void }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [start, setStart] = useState<'example' | 'blank'>('example');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string[] | null>(null);
  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>(`/api/projects/${projectId}/rule-sets`, {
        body: { name: name.trim(), description: description.trim() || null, yaml: start === 'example' ? EXAMPLE_RULE_SET : STARTER_RULE_SET },
      });
      toast.success(R.created);
      onDone();
      router.push(`${basePath}/rule-sets/${r.id}`);
    } catch (e) {
      setError([e instanceof Error ? e.message : String(e), ...detailLines((e as { details?: unknown }).details)]);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SheetHeader className="px-6 pt-6">
        <SheetTitle>{R.newTitle}</SheetTitle>
        <SheetDescription>{R.intro}</SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-6 pb-6">
        <Field label={R.name} id={`${id}-name`} required>
          <Input id={`${id}-name`} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={R.description} id={`${id}-desc`}>
          <Textarea id={`${id}-desc`} value={description} rows={2} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{R.startFrom}</legend>
          {(['example', 'blank'] as const).map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="radio" name={`${id}-start`} value={k} checked={start === k} onChange={() => setStart(k)} />
              {k === 'example' ? t.ruleSet.startExample : t.ruleSet.writeOwn}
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
        <Button onClick={create} disabled={busy || !name.trim()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {R.create}
        </Button>
      </SheetFooter>
    </>
  );
}
