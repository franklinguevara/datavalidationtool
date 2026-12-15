'use client';

import { CheckCircle2, Loader2, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useDeferredValue, useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { IssueBlock } from '@/components/rules/RulePreview';
import { YamlEditor, type YamlEditorHandle } from '@/components/rules/YamlEditor';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmDelete } from '@/components/workspace/ConfirmDelete';
import { DiffView } from '@/components/workspace/DiffView';
import { t } from '@/i18n/en';
import { ApiError, api, detailLines } from '@/lib/client-api';
import { parseFlow } from '@/lib/flows/parse';
import type { FlowIssue } from '@/lib/flows/types';
import { formatDateTime } from '@/lib/format';
import { FlowPreview } from './FlowPreview';

const E = t.flows.editor;
const W = t.workspace;

export interface FlowView {
  id: string;
  name: string;
  yaml: string;
  version: number;
  usedBy: { id: string; name: string }[];
  instances: number;
  warnings: FlowIssue[];
}
interface Version {
  version: number;
  yaml: string;
  changeNote: string | null;
  author: { id: string; name: string } | null;
  createdAt: string;
}

/**
 * Flow editor (FH §7): YAML editor with validation as you type (§2.6), auto-drawn stage preview, change note
 * on save (each saved YAML is a new version), version history with a diff against the editor. Warnings
 * against the monitors that use the flow come from the server (on load and after saving).
 */
export function FlowWorkbench({ flow, versions, timezone, canEdit, projectPath }: { flow: FlowView; versions: Version[]; timezone: string; canEdit: boolean; projectPath: string }) {
  const router = useRouter();
  const id = useId();
  const editor = useRef<YamlEditorHandle>(null);
  const [yaml, setYaml] = useState(flow.yaml);
  const [changeNote, setChangeNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [serverIssues, setServerIssues] = useState<{ errors: FlowIssue[]; warnings: FlowIssue[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const deferred = useDeferredValue(yaml);
  const parsed = useMemo(() => parseFlow(deferred), [deferred]);
  const dirty = yaml !== flow.yaml;
  const errors = useMemo(() => (serverIssues?.errors.length ? serverIssues.errors : parsed.ok ? [] : parsed.errors), [serverIssues, parsed]);
  const warnings = useMemo(() => serverIssues?.warnings ?? (dirty ? parsed.warnings : flow.warnings), [serverIssues, dirty, parsed, flow.warnings]);
  const issues = useMemo(() => [...errors, ...warnings].map((i) => ({ line: i.line, severity: i.severity, message: i.message })), [errors, warnings]);

  async function save() {
    setBusy(true);
    setServerIssues(null);
    setNotice(null);
    try {
      const r = await api<{ version: number; warnings: FlowIssue[] }>(`/api/flows/${flow.id}`, { method: 'PUT', body: { yaml, ...(changeNote.trim() ? { changeNote: changeNote.trim() } : {}) } });
      toast.success(E.saved(r.version));
      if (flow.usedBy.length) setNotice(E.monitorsChange(flow.usedBy.map((m) => m.name).join(', ')));
      setServerIssues({ errors: [], warnings: r.warnings });
      setChangeNote('');
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        const d = (Array.isArray(e.details) ? { errors: detailLines(e.details).map((message) => ({ severity: 'error' as const, message })) } : (e.details ?? {})) as { errors?: FlowIssue[]; warnings?: FlowIssue[] };
        setServerIssues({ errors: d.errors?.length ? d.errors : [{ severity: 'error', message: e.message }], warnings: d.warnings ?? [] });
      } else {
        toast.error(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {!canEdit ? <p className="rounded-md border bg-surface p-3 text-sm text-muted-foreground">{E.readOnly}</p> : null}
      <section aria-labelledby="flow-editor-heading" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="flow-editor-heading" className="text-lg font-semibold">
            {E.editor} <span className="text-sm font-normal text-muted-foreground">· {E.versionN(flow.version)}</span>
          </h2>
          <p className="text-sm text-muted-foreground">
            {W.usedBy(flow.usedBy.length)}
            {flow.usedBy.length ? `: ${flow.usedBy.map((m) => m.name).join(', ')}` : ''} · {E.tracked(flow.instances)}
          </p>
        </div>
        <YamlEditor
          ref={editor}
          id={`${id}-yaml`}
          value={yaml}
          onChange={(v) => {
            setYaml(v);
            setServerIssues(null);
          }}
          issues={issues}
          readOnly={!canEdit}
          ariaLabel={E.editor}
          ariaDescribedBy={`${id}-issues`}
        />
        <div id={`${id}-issues`} aria-live="polite" className="space-y-2">
          <IssueBlock kind="error" issues={errors} onLine={(l) => editor.current?.goToLine(l)} />
          <IssueBlock kind="warning" issues={warnings} onLine={(l) => editor.current?.goToLine(l)} />
          {errors.length === 0 && parsed.ok ? (
            <p className="flex items-center gap-2 text-sm text-status-pass">
              <CheckCircle2 className="size-4" aria-hidden />
              {E.valid} · {E.validStages(parsed.flow.stages.length)}
            </p>
          ) : null}
        </div>
        {canEdit ? (
          <div className="grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
            <Field label={E.changeNote} id={`${id}-note`} hint={E.changeNoteHint}>
              <Input id={`${id}-note`} value={changeNote} maxLength={500} onChange={(e) => setChangeNote(e.target.value)} />
            </Field>
            <div className="flex gap-2">
              {dirty ? (
                <Button variant="outline" disabled={busy} onClick={() => setYaml(flow.yaml)}>
                  {E.discard}
                </Button>
              ) : null}
              <Button onClick={save} disabled={busy || !dirty || errors.length > 0}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {busy ? E.saving : E.save}
              </Button>
            </div>
          </div>
        ) : null}
        {notice ? (
          <p role="status" className="rounded-md border border-l-4 border-l-brand bg-brand-tint/40 p-3 text-sm">
            {notice}
          </p>
        ) : null}
      </section>

      <FlowPreview flow={parsed.ok ? parsed.flow : null} />

      <section aria-labelledby="flow-history-heading" className="space-y-3">
        <h2 id="flow-history-heading" className="text-lg font-semibold">
          {E.history}
        </h2>
        <VersionList versions={versions} current={flow.version} editorYaml={yaml} timezone={timezone} />
      </section>

      {canEdit ? (
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => setDeleting(true)}>
            <Trash2 aria-hidden />
            {t.common.delete}
          </Button>
          <ConfirmDelete
            open={deleting}
            title={E.deleteTitle(flow.name)}
            body={E.deleteBody}
            onCancel={() => setDeleting(false)}
            onConfirm={async () => {
              await api(`/api/flows/${flow.id}`, { method: 'DELETE' });
              toast.success(E.deleted);
              router.push(`${projectPath}?tab=flows`);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

function VersionList({ versions, current, editorYaml, timezone }: { versions: Version[]; current: number; editorYaml: string; timezone: string }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ol className="divide-y rounded-md border bg-surface">
      {versions.map((v) => (
        <li key={v.version} className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="font-semibold tabular-nums">{E.versionN(v.version)}</span>
            {v.version === current ? <span className="rounded-sm bg-brand-tint px-1.5 text-xs font-medium text-brand">{W.querySets.current}</span> : null}
            <span className="text-muted-foreground">{W.querySets.by(v.author?.name ?? 'System', formatDateTime(new Date(v.createdAt), timezone))}</span>
            <Button variant="link" size="sm" className="ml-auto h-auto p-0" aria-expanded={open === v.version} onClick={() => setOpen(open === v.version ? null : v.version)}>
              {open === v.version ? E.hideCompare : E.compare}
            </Button>
          </div>
          {v.changeNote ? <p className="text-sm">{v.changeNote}</p> : null}
          {open === v.version ? <DiffView label={`${E.versionN(v.version)} → ${E.editor.toLowerCase()}`} before={v.yaml} after={editorYaml} /> : null}
        </li>
      ))}
    </ol>
  );
}
