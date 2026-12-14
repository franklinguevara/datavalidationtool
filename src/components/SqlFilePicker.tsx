'use client';

import { AlertTriangle, FileCode2, FileUp, XCircle } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import type { Issue, SqlFileValue, SqlParseResponse } from '@/lib/api-types';
import { MAX_SQL_FILE_BYTES } from '@/lib/validation/project';

interface Props {
  label?: string;
  value: SqlFileValue | null;
  onChange: (v: SqlFileValue | null) => void;
  /** Edit mode: the file already saved (shown until a new one is chosen). */
  current?: { fileName: string | null; checks: number } | null;
  /** Reports whether the chosen file parses (parent gates saving on it). */
  onParsed?: (ok: boolean | null) => void;
  /** Error shown under the drop zone by the parent (e.g. "Add a checks file."). */
  error?: string;
}

const S = t.sqlFile;

/** Checks file upload (DESIGN_SPEC §6.2): large drop zone, then a parsed preview with errors and warnings by line. */
export function SqlFilePicker({ label = t.wizard.checksFile, value, onChange, current, onParsed, error }: Props) {
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  // A parse result only describes the file it was computed for.
  const [result, setResult] = useState<{ file: SqlFileValue; data: SqlParseResponse | null } | null>(null);
  const preview = value && result?.file === value ? result.data : null;
  const loading = Boolean(value) && result?.file !== value;

  useEffect(() => {
    if (!value) return;
    const ctrl = new AbortController();
    api<SqlParseResponse>('/api/sql/parse', { body: { content: value.content }, signal: ctrl.signal })
      .then((r) => {
        setResult({ file: value, data: r });
        onParsed?.(r.source.errors.length === 0 && r.checks.length > 0);
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        setResult({ file: value, data: null });
        setFileError(e instanceof Error ? e.message : String(e));
        onParsed?.(false);
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-parse only when the file changes
  }, [value]);

  const change = (v: SqlFileValue | null) => {
    onChange(v);
    if (!v) onParsed?.(null);
  };

  async function take(file: File | undefined) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.sql')) return setFileError(S.onlySql);
    if (file.size > MAX_SQL_FILE_BYTES) return setFileError(S.tooBig);
    setFileError(null);
    change({ fileName: file.name, content: await file.text() });
  }

  const shownError = fileError ?? error;
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium" id={`${inputId}-label`}>
        {label}
      </p>
      <label
        htmlFor={inputId}
        className={cn(
          'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-border-strong bg-surface px-4 py-8 text-center text-sm transition-colors hover:border-brand hover:bg-brand-tint/30',
          'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand',
          dragging && 'border-brand bg-brand-tint',
          shownError && 'border-status-fail',
        )}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void take(e.dataTransfer.files?.[0]);
        }}
      >
        {value ? <FileCode2 className="size-8 text-brand" strokeWidth={1.5} aria-hidden /> : <FileUp className="size-8 text-muted-foreground" strokeWidth={1.5} aria-hidden />}
        {value ? (
          <>
            <span className="font-mono font-semibold">{value.fileName}</span>
            <span className="text-xs text-muted-foreground">{S.replace}</span>
          </>
        ) : current?.fileName ? (
          <>
            <span>{S.current(current.fileName, current.checks)}</span>
            <span className="text-xs text-muted-foreground">{S.replace}</span>
          </>
        ) : (
          <span>
            <span className="font-medium">{S.drop}</span> <span className="text-muted-foreground">{S.or}</span> <span className="font-medium text-brand underline">{S.choose}</span>
          </span>
        )}
        <input
          id={inputId}
          type="file"
          accept=".sql"
          className="sr-only"
          aria-labelledby={`${inputId}-label`}
          aria-describedby={shownError ? `${inputId}-error` : undefined}
          onChange={(e) => {
            void take(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </label>
      {value && (
        <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => change(null)}>
          {current?.fileName ? S.keepCurrent : S.remove}
        </Button>
      )}
      {shownError && (
        <p id={`${inputId}-error`} className="flex items-center gap-1 text-xs font-medium text-status-fail">
          <XCircle className="size-3.5" aria-hidden />
          {shownError}
        </p>
      )}
      {loading && (
        <p className="text-xs text-muted-foreground" role="status">
          {S.parsing}
        </p>
      )}
      {preview && !loading && <ParsePreview preview={preview} />}
    </div>
  );
}

export function ParsePreview({ preview }: { preview: SqlParseResponse }) {
  const { errors, warnings } = preview.source;
  return (
    <div className="space-y-2">
      <IssueList issues={errors} kind="error" />
      <IssueList issues={warnings} kind="warning" />
      {preview.checks.length > 0 && (
        <div className="relative max-h-64 overflow-auto rounded-md border bg-surface">
          <table className="w-full min-w-[30rem] text-xs">
            <caption className="sr-only">{S.found(preview.checks.length)}</caption>
            <thead className="sticky top-0 bg-surface-sunken text-left text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">{S.col.check}</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">{S.col.line}</th>
                <th scope="col" className="px-3 py-2 font-semibold">{S.col.key}</th>
                <th scope="col" className="px-3 py-2 font-semibold">{S.col.options}</th>
              </tr>
            </thead>
            <tbody>
              {preview.checks.map((c) => (
                <tr key={c.name} className="border-t">
                  <th scope="row" className="px-3 py-1.5 text-left font-mono font-normal">{c.name}</th>
                  <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{c.line}</td>
                  <td className="px-3 py-1.5 font-mono">{c.keyColumns.join(', ') || t.common.none}</td>
                  <td className="px-3 py-1.5">{checkFlags(c).join(' · ') || t.common.none}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{S.found(preview.checks.length)}</p>
    </div>
  );
}

export function checkFlags(c: { ignoreColumns: string[]; tolerance: string; caseInsensitive: boolean; trim: boolean; disabled: boolean }) {
  return [
    c.disabled && 'disabled',
    c.tolerance !== '0' && `tolerance ${c.tolerance}`,
    c.caseInsensitive && 'case-insensitive',
    c.trim && 'trim',
    c.ignoreColumns.length > 0 && `ignore ${c.ignoreColumns.join(', ')}`,
  ].filter((x): x is string => Boolean(x));
}

/** Parser errors and warnings with line numbers. Icon + word, never colour alone. */
export function IssueList({ issues, kind }: { issues: Issue[]; kind: 'error' | 'warning' }) {
  if (!issues.length) return null;
  const Icon = kind === 'error' ? XCircle : AlertTriangle;
  return (
    <ul className={cn('space-y-1 rounded-md border border-l-4 bg-surface p-3 text-xs', kind === 'error' ? 'border-l-status-fail' : 'border-l-status-warning')}>
      {issues.map((i, n) => (
        <li key={n} className="flex items-start gap-2">
          <Icon className={cn('mt-px size-3.5 shrink-0', kind === 'error' ? 'text-status-fail' : 'text-status-warning')} aria-hidden />
          <span>
            <span className={cn('font-semibold', kind === 'error' ? 'text-status-fail' : 'text-status-warning')}>{kind === 'error' ? S.error : S.warning}</span>
            {i.side ? ` (${S.side[i.side]})` : ''}
            {i.line ? `, ${S.line(i.line)}` : ''}
            {i.check ? <span className="font-mono"> [{i.check}]</span> : ''}: {i.message}
          </span>
        </li>
      ))}
    </ul>
  );
}
