'use client';

import { CheckCircle2, FlaskConical, Loader2, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useDeferredValue, useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { TierBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmDelete } from '@/components/workspace/ConfirmDelete';
import { DiffView } from '@/components/workspace/DiffView';
import { t } from '@/i18n/en';
import { ApiError, api, detailLines } from '@/lib/client-api';
import { formatDateTime } from '@/lib/format';
import { parseRuleSet, type RuleIssue, type RuleTier } from '@/lib/rules';
import { IssueBlock, RulePreview } from './RuleSetEditor';
import { YamlEditor, type YamlEditorHandle } from './YamlEditor';

const W = t.workspace;
const R = W.ruleSets;

export interface RuleSetView {
  id: string;
  name: string;
  description: string | null;
  yaml: string;
  version: number;
  usedBy: { id: string; name: string }[];
  warnings: RuleIssue[];
}
interface Version {
  version: number;
  yaml: string;
  changeNote: string | null;
  author: { id: string; name: string } | null;
  createdAt: string;
}
type Counts = { expected: number; review: number; extreme: number };
interface DryRun {
  before: Counts;
  after: Counts;
  changed: number;
  examples: { id: string; checkName: string; column: string | null; key: Record<string, string | null> | null; from: { tier: RuleTier; ruleName: string | null }; to: { tier: RuleTier; ruleName: string | null } }[];
  partialChecks: string[];
}

const TIERS = [
  ['extreme', 'EXTREME'],
  ['review', 'REVIEW'],
  ['expected', 'EXPECTED'],
] as const satisfies readonly (readonly [keyof Counts, RuleTier])[];

/**
 * Rule set editor page (MR §4.2, §6.6–6.7, §12.2): YAML editor with validation as you type, rule list
 * preview, change note on save (each saved YAML is a new version), "Test against a run" with the YAML
 * in the editor, version history with a diff against the editor.
 */
export function RuleSetWorkbench({
  ruleSet,
  versions,
  runs,
  timezone,
  canEdit,
  projectPath,
}: {
  ruleSet: RuleSetView;
  versions: Version[];
  runs: { id: string; label: string }[];
  timezone: string;
  canEdit: boolean;
  projectPath: string;
}) {
  const router = useRouter();
  const id = useId();
  const editor = useRef<YamlEditorHandle>(null);
  const [yaml, setYaml] = useState(ruleSet.yaml);
  const [name, setName] = useState(ruleSet.name);
  const [description, setDescription] = useState(ruleSet.description ?? '');
  const [changeNote, setChangeNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [serverIssues, setServerIssues] = useState<{ errors: RuleIssue[]; warnings: RuleIssue[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const deferred = useDeferredValue(yaml);
  const parsed = useMemo(() => parseRuleSet(deferred), [deferred]);
  const yamlDirty = yaml !== ruleSet.yaml;
  const detailsDirty = name.trim() !== ruleSet.name || (description.trim() || null) !== ruleSet.description;
  const errors = useMemo(() => (serverIssues?.errors.length ? serverIssues.errors : parsed.ok ? [] : parsed.errors), [serverIssues, parsed]);
  // Context warnings (unknown checks/columns, §6.6) come from the server; parser warnings update live.
  const warnings = useMemo(() => serverIssues?.warnings ?? (yamlDirty ? parsed.warnings : ruleSet.warnings), [serverIssues, yamlDirty, parsed, ruleSet.warnings]);
  const issues = useMemo(() => [...errors, ...warnings].map((i) => ({ line: i.line, severity: i.severity, message: i.ruleName ? `${i.ruleName}: ${i.message}` : i.message })), [errors, warnings]);

  async function save() {
    setBusy(true);
    setServerIssues(null);
    setNotice(null);
    try {
      const body: Record<string, unknown> = {};
      if (yamlDirty) body.yaml = yaml;
      if (name.trim() !== ruleSet.name) body.name = name.trim();
      if ((description.trim() || null) !== ruleSet.description) body.description = description.trim() || null;
      if (changeNote.trim()) body.changeNote = changeNote.trim();
      const r = await api<{ version: number; warnings: RuleIssue[] }>(`/api/rule-sets/${ruleSet.id}`, { method: 'PUT', body });
      toast.success(R.saved(r.version));
      if (r.version !== ruleSet.version && ruleSet.usedBy.length) setNotice(R.monitorsChange(ruleSet.usedBy.map((m) => m.name).join(', ')));
      setServerIssues({ errors: [], warnings: r.warnings });
      setChangeNote('');
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        const d = (Array.isArray(e.details) ? { errors: detailLines(e.details).map((message) => ({ severity: 'error' as const, message })) } : (e.details ?? {})) as {
          errors?: RuleIssue[];
          warnings?: RuleIssue[];
        };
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
      {canEdit ? (
        <section aria-labelledby="rs-details-heading" className="grid gap-4 rounded-md border bg-surface p-4 md:grid-cols-2">
          <h2 id="rs-details-heading" className="sr-only">
            {W.querySets.details}
          </h2>
          <Field label={R.name} id={`${id}-name`} required>
            <Input id={`${id}-name`} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={R.description} id={`${id}-desc`}>
            <Textarea id={`${id}-desc`} value={description} rows={1} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </section>
      ) : null}

      <section aria-labelledby="rs-editor-heading" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="rs-editor-heading" className="text-lg font-semibold">
            {R.editor} <span className="text-sm font-normal text-muted-foreground">· {R.versionN(ruleSet.version)}</span>
          </h2>
          <p className="text-sm text-muted-foreground">{W.usedBy(ruleSet.usedBy.length)}</p>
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
          ariaLabel={R.editor}
          ariaDescribedBy={`${id}-issues`}
        />
        <div id={`${id}-issues`} aria-live="polite" className="space-y-2">
          <IssueBlock kind="error" issues={errors} onLine={(l) => editor.current?.goToLine(l)} />
          <IssueBlock kind="warning" issues={warnings} onLine={(l) => editor.current?.goToLine(l)} />
          {errors.length === 0 && parsed.ok ? (
            <p className="flex items-center gap-2 text-sm text-status-pass">
              <CheckCircle2 className="size-4" aria-hidden />
              {R.valid} · {t.ruleSet.valid(parsed.ruleSet.rules.length)}
            </p>
          ) : null}
        </div>
        {canEdit ? (
          <div className="grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
            <Field label={R.changeNote} id={`${id}-note`} hint={R.changeNoteHint}>
              <Input id={`${id}-note`} value={changeNote} maxLength={500} onChange={(e) => setChangeNote(e.target.value)} />
            </Field>
            <div className="flex gap-2">
              {yamlDirty ? (
                <Button variant="outline" disabled={busy} onClick={() => setYaml(ruleSet.yaml)}>
                  {t.ruleSet.discard}
                </Button>
              ) : null}
              <Button onClick={save} disabled={busy || (!yamlDirty && !detailsDirty) || errors.length > 0 || !name.trim()}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {busy ? R.saving : R.save}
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

      <RulePreview ruleSet={parsed.ok ? parsed.ruleSet : null} />

      {canEdit ? <DryRunPanel ruleSetId={ruleSet.id} yaml={yaml} runs={runs} disabled={!parsed.ok} /> : null}

      <section aria-labelledby="rs-history-heading" className="space-y-3">
        <h2 id="rs-history-heading" className="text-lg font-semibold">
          {R.history}
        </h2>
        <VersionList versions={versions} current={ruleSet.version} editorYaml={yaml} timezone={timezone} />
      </section>

      {canEdit ? (
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => setDeleting(true)}>
            <Trash2 aria-hidden />
            {t.common.delete}
          </Button>
          <ConfirmDelete
            open={deleting}
            title={R.deleteTitle(ruleSet.name)}
            body={R.deleteBody}
            onCancel={() => setDeleting(false)}
            onConfirm={async () => {
              await api(`/api/rule-sets/${ruleSet.id}`, { method: 'DELETE' });
              toast.success(R.deleted);
              router.push(`${projectPath}?tab=rule-sets`);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

function DryRunPanel({ ruleSetId, yaml, runs, disabled }: { ruleSetId: string; yaml: string; runs: { id: string; label: string }[]; disabled: boolean }) {
  const id = useId();
  const [runId, setRunId] = useState(runs[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DryRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function test() {
    setBusy(true);
    setError(null);
    try {
      setResult(await api<DryRun>(`/api/rule-sets/${ruleSetId}/dry-run`, { body: { yaml, runId } }));
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="rs-dry-heading" className="space-y-3 rounded-md border bg-surface p-4">
      <div>
        <h2 id="rs-dry-heading" className="flex items-center gap-2 font-semibold">
          <FlaskConical className="size-4" aria-hidden />
          {R.dryRun}
        </h2>
        <p className="text-sm text-muted-foreground">{R.dryRunHint}</p>
      </div>
      {runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">{R.noRuns}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={R.pickRun} id={`${id}-run`} className="min-w-64 flex-1">
            <NativeSelect id={`${id}-run`} value={runId} onChange={(e) => setRunId(e.target.value)}>
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Button variant="outline" onClick={test} disabled={busy || disabled || !runId}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {busy ? R.testing : R.runDryRun}
          </Button>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-sm font-medium text-status-fail">
          {error}
        </p>
      ) : null}
      {result ? (
        <div role="status" className="space-y-3">
          <table className="text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="pr-6 font-semibold">
                  <span className="sr-only">{R.tier}</span>
                </th>
                <th scope="col" className="pr-6 text-right font-semibold">{R.before}</th>
                <th scope="col" className="text-right font-semibold">{R.after}</th>
              </tr>
            </thead>
            <tbody>
              {TIERS.map(([key, tier]) => (
                <tr key={tier}>
                  <th scope="row" className="py-1 pr-6 text-left font-normal">
                    <TierBadge tier={tier} size="sm" />
                  </th>
                  <td className="pr-6 text-right tabular-nums">{result.before[key].toLocaleString()}</td>
                  <td className="text-right font-medium tabular-nums">{result.after[key].toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-sm font-medium">{R.changed(result.changed)}</p>
          {result.examples.length ? (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-surface-sunken text-left text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-1.5 font-semibold">Check</th>
                    <th scope="col" className="px-3 py-1.5 font-semibold">Key</th>
                    <th scope="col" className="px-3 py-1.5 font-semibold">Column</th>
                    <th scope="col" className="px-3 py-1.5 font-semibold">{R.before}</th>
                    <th scope="col" className="px-3 py-1.5 font-semibold">{R.after}</th>
                  </tr>
                </thead>
                <tbody>
                  {result.examples.map((x) => (
                    <tr key={x.id} className="border-t align-top">
                      <td className="px-3 py-1.5 font-mono">{x.checkName}</td>
                      <td className="px-3 py-1.5 font-mono">{x.key ? Object.values(x.key).join(', ') : '—'}</td>
                      <td className="px-3 py-1.5 font-mono">{x.column ?? '—'}</td>
                      <td className="px-3 py-1.5">
                        <TierBadge tier={x.from.tier} size="sm" /> <span className="text-muted-foreground">{x.from.ruleName ?? ''}</span>
                      </td>
                      <td className="px-3 py-1.5">
                        <TierBadge tier={x.to.tier} size="sm" /> <span className="text-muted-foreground">{x.to.ruleName ?? ''}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function VersionList({ versions, current, editorYaml, timezone }: { versions: Version[]; current: number; editorYaml: string; timezone: string }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ol className="divide-y rounded-md border bg-surface">
      {versions.map((v) => (
        <li key={v.version} className="space-y-2 px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="font-semibold tabular-nums">{R.versionN(v.version)}</span>
            {v.version === current ? <span className="rounded-sm bg-brand-tint px-1.5 text-xs font-medium text-brand">{W.querySets.current}</span> : null}
            <span className="text-muted-foreground">{W.querySets.by(v.author?.name ?? 'System', formatDateTime(new Date(v.createdAt), timezone))}</span>
            <Button variant="link" size="sm" className="ml-auto h-auto p-0" aria-expanded={open === v.version} onClick={() => setOpen(open === v.version ? null : v.version)}>
              {open === v.version ? R.hideCompare : R.compare}
            </Button>
          </div>
          {v.changeNote ? <p className="text-sm">{v.changeNote}</p> : null}
          {open === v.version ? <DiffView label={`${R.versionN(v.version)} → ${R.editor.toLowerCase()}`} before={v.yaml} after={editorYaml} /> : null}
        </li>
      ))}
    </ol>
  );
}
