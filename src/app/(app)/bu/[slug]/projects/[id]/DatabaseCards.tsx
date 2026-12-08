'use client';

import { ArrowRight, CheckCircle2, Loader2, Pencil, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ConnectionForm, storedTest, type LastTest } from '@/components/ConnectionForm';
import { EngineTag } from '@/components/EngineTag';
import { SqlFilePicker } from '@/components/SqlFilePicker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { ParseSummary, SqlFileValue } from '@/lib/api-types';
import { api, detailLines } from '@/lib/client-api';
import { savedSecretsFromDto, stateFromDto, toConnectionPayload, validateConnectionForm, type ConnectionFormState } from '@/lib/connection-form';
import { connectionTarget, formatDateTime } from '@/lib/format';
import type { ConnectionDto } from '@/lib/projects/dto';
import { t } from '@/i18n/en';

const D = t.project.db;

interface Props {
  projectId: string;
  timezone: string;
  connections: { SOURCE: ConnectionDto | null; TARGET: ConnectionDto | null };
  checkCounts: { SOURCE: number; TARGET: number | null };
  oracleEnabled: boolean;
}

/** The two clickable database cards; each opens the shared ConnectionForm in a side sheet (SPEC §11.3). */
export function DatabaseCards({ projectId, timezone, connections, checkCounts, oracleEnabled }: Props) {
  const [editing, setEditing] = useState<'SOURCE' | 'TARGET' | null>(null);
  return (
    <div className="grid items-stretch gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
      {(['SOURCE', 'TARGET'] as const).map((role, i) => {
        const c = connections[role];
        if (!c) return null;
        const count = role === 'TARGET' && c.usesSourceFile ? checkCounts.SOURCE : (checkCounts[role] ?? 0);
        const roleLabel = role === 'SOURCE' ? D.source : D.target;
        return (
          <div key={role} className="contents">
            {i === 1 ? <ArrowRight className="hidden size-5 self-center text-muted-foreground md:block" aria-hidden /> : null}
            <div className="relative min-w-0 rounded-md border bg-surface p-4 transition-colors has-[button:hover]:border-brand has-[button:hover]:bg-brand-tint/30">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{roleLabel}</p>
                <button
                  type="button"
                  onClick={() => setEditing(role)}
                  aria-label={D.edit(roleLabel.toLowerCase(), c.label)}
                  className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-brand after:absolute after:inset-0 after:rounded-md hover:underline"
                >
                  <Pencil className="size-3.5" aria-hidden />
                  {D.editLabel}
                </button>
              </div>
              <p className="mt-1 flex items-center gap-2 text-base font-semibold">
                <EngineTag engine={c.engine} /> {c.label}
              </p>
              <dl className="mt-3 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">{c.engine === 'SNOWFLAKE' ? D.account : D.host}</dt>
                <dd className="truncate font-mono text-xs leading-5">{connectionTarget(c)}</dd>
                <dt className="text-muted-foreground">{D.connection}</dt>
                <dd>{c.connectionType === 'SSH_TUNNEL' ? D.ssh(c.ssh?.host ?? '?') : D.direct}</dd>
                <dt className="text-muted-foreground">{D.lastTest}</dt>
                <dd>
                  {c.lastTestOk === null ? (
                    <span className="text-muted-foreground">{D.notTested}</span>
                  ) : (
                    <span className={`inline-flex items-center gap-1 ${c.lastTestOk ? 'text-status-pass' : 'text-status-fail'}`}>
                      {c.lastTestOk ? <CheckCircle2 className="size-4" aria-hidden /> : <XCircle className="size-4" aria-hidden />}
                      {c.lastTestOk ? D.connected : D.failed}
                      <span className="text-muted-foreground">· {formatDateTime(c.lastTestedAt, timezone)}</span>
                    </span>
                  )}
                </dd>
                <dt className="text-muted-foreground">{D.checksFile}</dt>
                <dd>
                  {c.usesSourceFile ? D.sameAsSource : (c.sqlFileName ?? t.common.none)} · {D.checks(count)}
                </dd>
              </dl>
            </div>
          </div>
        );
      })}
      <Sheet open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent className="w-full gap-0 overflow-y-auto data-[side=right]:sm:max-w-2xl">
          {editing && connections[editing] && (
            <EditConnection
              key={editing}
              projectId={projectId}
              connection={connections[editing]!}
              currentChecks={editing === 'SOURCE' ? checkCounts.SOURCE : (checkCounts.TARGET ?? checkCounts.SOURCE)}
              oracleEnabled={oracleEnabled}
              onDone={() => setEditing(null)}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function EditConnection({
  projectId,
  connection,
  currentChecks,
  oracleEnabled,
  onDone,
}: {
  projectId: string;
  connection: ConnectionDto;
  currentChecks: number;
  oracleEnabled: boolean;
  onDone: () => void;
}) {
  const router = useRouter();
  const role = connection.role;
  const saved = useMemo(() => savedSecretsFromDto(connection), [connection]);
  const [form, setForm] = useState<ConnectionFormState>(() => stateFromDto(connection));
  const [formDirty, setFormDirty] = useState(false);
  const [lastTest, setLastTest] = useState<LastTest>(null);
  const [file, setFile] = useState<SqlFileValue | null>(null);
  const [fileOk, setFileOk] = useState<boolean | null>(null);
  const [sameFile, setSameFile] = useState(connection.usesSourceFile);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const errors = useMemo(() => validateConnectionForm(form, saved), [form, saved]);

  const sqlChanged = file !== null || (role === 'TARGET' && sameFile !== connection.usesSourceFile);
  const needsTargetFile = role === 'TARGET' && !sameFile && connection.usesSourceFile && !file;

  async function save() {
    setShowErrors(true);
    setResult(null);
    if (formDirty && Object.keys(errors).length) return;
    if (fileOk === false || needsTargetFile) return;
    setSaving(true);
    const lines: string[] = [];
    try {
      if (sqlChanged) {
        const sqlFile = role === 'TARGET' && sameFile ? null : file;
        const r = await api<ParseSummary>(`/api/projects/${projectId}/connections/${role.toLowerCase()}/sql`, { body: { sqlFile } });
        for (const e of r.pairing.errors) lines.push(`${e.side ? `${e.side.toLowerCase()} ` : ''}line ${e.line}: ${e.message}`);
      }
      if (formDirty) {
        await api(`/api/projects/${projectId}/connections/${role.toLowerCase()}`, {
          method: 'PUT',
          body: { connection: toConnectionPayload(form), lastTest: storedTest(lastTest) },
        });
      }
      if (lines.length) {
        setResult({ ok: false, lines: [D.savedUnpaired, ...lines] });
      } else {
        toast.success(D.saved);
        onDone();
      }
      router.refresh();
    } catch (e) {
      setResult({ ok: false, lines: [e instanceof Error ? e.message : String(e), ...detailLines((e as { details?: unknown }).details)] });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <SheetHeader className="px-6 pt-6">
        <SheetTitle>{role === 'SOURCE' ? t.wizard.steps[1] : t.wizard.steps[2]}</SheetTitle>
        <SheetDescription>{D.sheetIntro}</SheetDescription>
      </SheetHeader>
      <div className="space-y-6 px-6 pb-6">
        <ConnectionForm
          role={role}
          value={form}
          onChange={(v) => {
            setForm(v);
            setFormDirty(true);
          }}
          errors={errors}
          showErrors={showErrors}
          saved={saved}
          projectId={projectId}
          lastTest={lastTest}
          onTested={(r) => {
            setLastTest(r);
            if (r) setFormDirty(true); // record the test result even when no field changed
          }}
          oracleEnabled={oracleEnabled}
        />
        <hr />
        {role === 'TARGET' && (
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={sameFile} onCheckedChange={(v) => setSameFile(Boolean(v))} className="mt-0.5" />
            <span>
              <span className="font-medium">{t.wizard.sameFile}</span>
              <span className="block text-xs text-muted-foreground">{t.wizard.sameFileHint}</span>
            </span>
          </label>
        )}
        {!(role === 'TARGET' && sameFile) && (
          <SqlFilePicker
            value={file}
            onChange={setFile}
            onParsed={setFileOk}
            current={connection.usesSourceFile ? null : { fileName: connection.sqlFileName, checks: currentChecks }}
          />
        )}
        {showErrors && needsTargetFile && <p className="text-xs font-medium text-status-fail">{D.needTargetFile}</p>}
        {result && (
          <div role="alert" className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-3 text-sm">
            {result.lines.map((l, i) => (
              <p key={i} className={i === 0 ? 'font-semibold text-status-fail' : 'text-xs'}>
                {l}
              </p>
            ))}
          </div>
        )}
      </div>
      <SheetFooter className="sticky bottom-0 flex-row justify-end gap-2 border-t bg-surface px-6 py-4">
        <Button variant="outline" onClick={onDone}>
          {result ? t.common.close : t.common.cancel}
        </Button>
        <Button onClick={save} disabled={saving || (!formDirty && !sqlChanged)}>
          {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {saving ? D.saving : D.save}
        </Button>
      </SheetFooter>
    </>
  );
}
