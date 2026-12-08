'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ConnectionForm, type LastTest } from '@/components/ConnectionForm';
import { EngineTag } from '@/components/EngineTag';
import { SqlFilePicker } from '@/components/SqlFilePicker';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { ParseSummary, SqlFileValue } from '@/lib/api-types';
import { api, detailLines } from '@/lib/client-api';
import { savedSecretsFromDto, stateFromDto, toConnectionPayload, validateConnectionForm, type ConnectionFormState } from '@/lib/connection-form';
import { connectionTarget, ENGINE_LABELS, formatDateTime } from '@/lib/format';
import type { ConnectionDto } from '@/lib/projects/dto';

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
    <div className="grid gap-4 md:grid-cols-2">
      {(['SOURCE', 'TARGET'] as const).map((role) => {
        const c = connections[role];
        if (!c) return null;
        const count = role === 'TARGET' && c.usesSourceFile ? checkCounts.SOURCE : (checkCounts[role] ?? 0);
        return (
          <button
            key={role}
            type="button"
            onClick={() => setEditing(role)}
            className="rounded-xl border bg-card p-4 text-left shadow-xs transition-colors hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            aria-label={`Edit ${role === 'SOURCE' ? 'source' : 'target'} database ${c.label}`}
          >
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{role === 'SOURCE' ? 'Source' : 'Target'}</p>
              <span className="text-xs text-muted-foreground underline">Edit</span>
            </div>
            <p className="mt-1 flex items-center gap-2 text-base font-medium">
              <EngineTag engine={c.engine} /> {c.label}
            </p>
            <dl className="mt-3 grid grid-cols-[7rem_1fr] gap-x-2 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Engine</dt>
              <dd>{ENGINE_LABELS[c.engine]}</dd>
              <dt className="text-muted-foreground">{c.engine === 'SNOWFLAKE' ? 'Account / DB' : 'Host / DB'}</dt>
              <dd className="truncate font-mono text-xs leading-5">{connectionTarget(c)}</dd>
              <dt className="text-muted-foreground">Connection</dt>
              <dd>{c.connectionType === 'SSH_TUNNEL' ? `SSH tunnel via ${c.ssh?.host ?? '?'}` : 'Direct'}</dd>
              <dt className="text-muted-foreground">Last test</dt>
              <dd className={c.lastTestOk === null ? 'text-muted-foreground' : c.lastTestOk ? 'text-status-pass' : 'text-status-fail'}>
                {c.lastTestOk === null ? 'Not tested' : `${c.lastTestOk ? '✓ OK' : '✕ Failed'} · ${formatDateTime(c.lastTestedAt, timezone)}`}
              </dd>
              <dt className="text-muted-foreground">Queries file</dt>
              <dd>
                {c.usesSourceFile ? 'Same file as source' : (c.sqlFileName ?? '—')} · {count} check{count === 1 ? '' : 's'}
              </dd>
            </dl>
          </button>
        );
      })}
      <Sheet open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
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
          body: { connection: toConnectionPayload(form), lastTest },
        });
      }
      if (lines.length) {
        setResult({ ok: false, lines: ['Saved, but source and target checks do not pair — runs are blocked until fixed:', ...lines] });
      } else {
        toast.success('Database saved');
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
      <SheetHeader>
        <SheetTitle>{role === 'SOURCE' ? 'Source database' : 'Target database'}</SheetTitle>
        <SheetDescription>Secret fields are never shown; leave them blank to keep the saved values.</SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-4">
        <ConnectionForm
          role={role}
          value={form}
          onChange={(v) => {
            setForm(v);
            setFormDirty(true);
          }}
          errors={errors}
          showErrors={showErrors || formDirty}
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
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={sameFile} onChange={(e) => setSameFile(e.target.checked)} />
            Use the same queries file as source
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
        {showErrors && needsTargetFile && <p className="text-xs text-status-fail">Upload the target queries file, or tick the box above.</p>}
        {result && (
          <div role="alert" className="rounded-md border border-status-fail/40 bg-status-fail-bg p-3 text-xs text-status-fail">
            {result.lines.map((l, i) => (
              <p key={i} className={i === 0 ? 'font-medium' : undefined}>
                {l}
              </p>
            ))}
          </div>
        )}
      </div>
      <SheetFooter className="flex-row justify-end gap-2 border-t">
        <Button variant="outline" onClick={onDone}>
          {result ? 'Close' : 'Cancel'}
        </Button>
        <Button onClick={save} disabled={saving || (!formDirty && !sqlChanged)}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </SheetFooter>
    </>
  );
}
