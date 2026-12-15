'use client';

import { ChevronRight, Clock, Loader2, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { SqlFilePicker } from '@/components/SqlFilePicker';
import { SqlViewer } from '@/components/SqlViewer';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import type { SqlFileValue } from '@/lib/api-types';
import { api, detailLines } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';
import { ConfirmDelete } from './ConfirmDelete';
import { DiffView } from './DiffView';

const W = t.workspace;
const Q = W.querySets;

export interface QuerySetView {
  id: string;
  name: string;
  description: string | null;
  sourceFileName: string;
  sourceFile: string;
  targetFileName: string | null;
  targetFile: string | null;
  version: number;
  usedBy: { id: string; name: string }[];
  checks: {
    id: string;
    name: string;
    description: string | null;
    sourceSql: string;
    targetSql: string;
    keyColumns: string[];
    usesWindow: boolean;
  }[];
}
interface Version {
  version: number;
  createdAt: string;
  author: string;
  checkCount: number;
  sourceFile?: string;
  targetFile?: string | null;
}

/**
 * Query set detail (MR §12.2): details, replace either file (saved as a new version), parsed checks with
 * source and target SQL side by side, version history with a diff against the current files.
 */
export function QuerySetDetail({
  querySet: q,
  versions,
  timezone,
  canManage,
  projectPath,
  monitorsPath,
}: {
  querySet: QuerySetView;
  versions: Version[];
  timezone: string;
  canManage: boolean;
  projectPath: string;
  /** Monitor pages live at `${monitorsPath}/:id`. */
  monitorsPath: string;
}) {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {canManage ? <DetailsForm q={q} /> : null}
        {canManage ? <FilesForm q={q} /> : null}
      </div>

      <section aria-labelledby="qs-used-heading" className="space-y-2 rounded-md border bg-surface p-4">
        <h2 id="qs-used-heading" className="font-semibold">
          {W.usedBy(q.usedBy.length)}
        </h2>
        {q.usedBy.length ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {q.usedBy.map((m) => (
              <li key={m.id}>
                <a href={`${monitorsPath}/${m.id}`} className="text-brand hover:underline">
                  {m.name}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{W.noneUsing}</p>
        )}
      </section>

      <section aria-labelledby="qs-checks-heading" className="space-y-3">
        <h2 id="qs-checks-heading" className="text-lg font-semibold">
          {Q.parsedChecks} <span className="text-sm font-normal text-muted-foreground">· {Q.checkCount(q.checks.length)}</span>
        </h2>
        <ul className="divide-y rounded-md border bg-surface">
          {q.checks.map((c) => (
            <li key={c.id}>
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="size-4 shrink-0 transition-transform group-open:rotate-90" aria-hidden />
                  <span className="font-mono text-sm font-medium">{c.name}</span>
                  {c.usesWindow ? (
                    <span className="inline-flex items-center gap-1 rounded-sm border px-1.5 text-xs">
                      <Clock className="size-3" aria-hidden />
                      {Q.usesWindow}
                    </span>
                  ) : null}
                  <span className="ml-auto text-xs text-muted-foreground">{c.keyColumns.length ? `${Q.keys}: ${c.keyColumns.join(', ')}` : Q.noKeys}</span>
                </summary>
                <div className="space-y-2 px-4 pb-4">
                  {c.description ? <p className="text-sm text-muted-foreground">{c.description}</p> : null}
                  <div className="grid gap-3 lg:grid-cols-2">
                    <div>
                      <p className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{Q.sourceSql}</p>
                      <SqlViewer sql={c.sourceSql} />
                    </div>
                    <div>
                      <p className="mb-1 text-xs font-semibold text-muted-foreground uppercase">{Q.targetSql}</p>
                      <SqlViewer sql={c.targetSql} />
                    </div>
                  </div>
                </div>
              </details>
            </li>
          ))}
        </ul>
      </section>

      <History q={q} versions={versions} timezone={timezone} />

      {canManage ? (
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => setDeleting(true)}>
            <Trash2 aria-hidden />
            {t.common.delete}
          </Button>
          <ConfirmDelete
            open={deleting}
            title={Q.deleteTitle(q.name)}
            body={Q.deleteBody}
            onCancel={() => setDeleting(false)}
            onConfirm={async () => {
              await api(`/api/query-sets/${q.id}`, { method: 'DELETE' });
              toast.success(Q.deleted);
              router.push(`${projectPath}?tab=query-sets`);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

function ErrorBox({ lines }: { lines: string[] }) {
  return (
    <div role="alert" className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-3 text-sm">
      {lines.map((l, i) => (
        <p key={i} className={i === 0 ? 'font-semibold text-status-fail' : 'text-xs'}>
          {l}
        </p>
      ))}
    </div>
  );
}
const errorLines = (e: unknown) => [e instanceof Error ? e.message : String(e), ...detailLines((e as { details?: unknown }).details)];

function DetailsForm({ q }: { q: QuerySetView }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState(q.name);
  const [description, setDescription] = useState(q.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string[] | null>(null);
  const dirty = name.trim() !== q.name || (description.trim() || null) !== q.description;
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/query-sets/${q.id}`, { method: 'PUT', body: { name: name.trim(), description: description.trim() || null } });
      toast.success(Q.savedNoVersion);
      router.refresh();
    } catch (e) {
      setError(errorLines(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="qs-details-heading" className="space-y-3 rounded-md border bg-surface p-4">
      <h2 id="qs-details-heading" className="font-semibold">
        {Q.details}
      </h2>
      <Field label={Q.name} id={`${id}-name`} required>
        <Input id={`${id}-name`} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={Q.description} id={`${id}-desc`}>
        <Textarea id={`${id}-desc`} value={description} rows={2} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      {error ? <ErrorBox lines={error} /> : null}
      <Button variant="outline" onClick={save} disabled={busy || !dirty || !name.trim()}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
        {Q.saveDetails}
      </Button>
    </section>
  );
}

function FilesForm({ q }: { q: QuerySetView }) {
  const router = useRouter();
  const [source, setSource] = useState<SqlFileValue | null>(null);
  const [target, setTarget] = useState<SqlFileValue | null>(null);
  const [same, setSame] = useState(q.targetFile === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const sameChanged = same !== (q.targetFile === null);
  const needsTarget = !same && q.targetFile === null && !target;
  const dirty = Boolean(source) || Boolean(target) || sameChanged;
  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body: Record<string, unknown> = {};
      if (source) body.sourceFile = source;
      if (same && sameChanged) body.targetFile = null;
      else if (!same && target) body.targetFile = target;
      const r = await api<{ version: number; removedChecks: string[] }>(`/api/query-sets/${q.id}`, { method: 'PUT', body });
      toast.success(r.version !== q.version ? Q.saved(r.version) : Q.savedNoVersion);
      if (r.removedChecks.length) setNotice(Q.removedChecks(r.removedChecks.join(', ')));
      setSource(null);
      setTarget(null);
      router.refresh();
    } catch (e) {
      setError(errorLines(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="qs-files-heading" className="space-y-3 rounded-md border bg-surface p-4">
      <h2 id="qs-files-heading" className="font-semibold">
        {Q.files} <span className="text-sm font-normal text-muted-foreground">· {Q.versionN(q.version)}</span>
      </h2>
      <SqlFilePicker label={Q.replaceSource} value={source} onChange={setSource} current={{ fileName: q.sourceFileName, checks: q.checks.length }} />
      <label className="flex items-start gap-2 text-sm">
        <Checkbox checked={same} onCheckedChange={(v) => setSame(Boolean(v))} className="mt-0.5" />
        <span className="font-medium">{Q.useSameFile}</span>
      </label>
      {!same ? (
        <SqlFilePicker label={Q.replaceTarget} value={target} onChange={setTarget} current={q.targetFileName ? { fileName: q.targetFileName, checks: q.checks.length } : null} />
      ) : null}
      {error ? <ErrorBox lines={error} /> : null}
      {notice ? (
        <p role="status" className="rounded-md border border-l-4 border-l-tier-review bg-tier-review-bg p-3 text-sm">
          {notice}
        </p>
      ) : null}
      <Button onClick={save} disabled={busy || !dirty || needsTarget}>
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
        {Q.saveFiles}
      </Button>
    </section>
  );
}

function History({ q, versions, timezone }: { q: QuerySetView; versions: Version[]; timezone: string }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section aria-labelledby="qs-history-heading" className="space-y-3">
      <h2 id="qs-history-heading" className="text-lg font-semibold">
        {Q.history}
      </h2>
      <ol className="divide-y rounded-md border bg-surface">
        {versions.map((v) => {
          const current = v.version === q.version;
          return (
            <li key={v.version} className="space-y-3 px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="font-semibold tabular-nums">{Q.versionN(v.version)}</span>
                {current ? <span className="rounded-sm bg-brand-tint px-1.5 text-xs font-medium text-brand">{Q.current}</span> : null}
                <span className="text-muted-foreground">{Q.by(v.author, formatDateTime(new Date(v.createdAt), timezone))}</span>
                <span className="text-muted-foreground">· {Q.checkCount(v.checkCount)}</span>
                {!current && v.sourceFile !== undefined ? (
                  <Button variant="link" size="sm" className="ml-auto h-auto p-0" aria-expanded={open === v.version} onClick={() => setOpen(open === v.version ? null : v.version)}>
                    {open === v.version ? Q.hideCompare : Q.compare}
                  </Button>
                ) : null}
              </div>
              {open === v.version && v.sourceFile !== undefined ? (
                <div className="grid gap-3 xl:grid-cols-2">
                  <DiffView label={`${Q.side.source} · ${Q.versionN(v.version)} → ${Q.current.toLowerCase()}`} before={v.sourceFile} after={q.sourceFile} />
                  <DiffView label={`${Q.side.target} · ${Q.versionN(v.version)} → ${Q.current.toLowerCase()}`} before={v.targetFile ?? v.sourceFile} after={q.targetFile ?? q.sourceFile} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
