'use client';

import { useEffect, useState } from 'react';
import { cn } from 'cn';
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
}

/** Drag & drop `.sql` upload with an inline parse preview (SPEC §11.2). */
export function SqlFilePicker({ label = 'Queries file', value, onChange, current, onParsed }: Props) {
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
    if (!file.name.toLowerCase().endsWith('.sql')) return setFileError('Only .sql files are accepted');
    if (file.size > MAX_SQL_FILE_BYTES) return setFileError('The .sql file must be at most 2 MB');
    setFileError(null);
    change({ fileName: file.name, content: await file.text() });
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <label
        className={cn(
          'flex cursor-pointer flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed p-4 text-center text-sm text-muted-foreground transition-colors hover:bg-muted/40',
          dragging && 'border-primary bg-muted/60',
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
        <span>
          {value ? (
            <>
              <strong className="text-foreground">{value.fileName}</strong> — drop another file to replace it
            </>
          ) : current?.fileName ? (
            <>
              Current: <strong className="text-foreground">{current.fileName}</strong> ({current.checks} checks) — drop a new
              .sql file to replace it
            </>
          ) : (
            'Drop a .sql file here, or click to choose one'
          )}
        </span>
        <input
          type="file"
          accept=".sql"
          className="sr-only"
          onChange={(e) => {
            void take(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </label>
      {value && (
        <button type="button" className="text-xs underline" onClick={() => change(null)}>
          {current?.fileName ? 'Keep the current file' : 'Remove file'}
        </button>
      )}
      {fileError && <p className="text-xs text-status-fail">{fileError}</p>}
      {loading && <p className="text-xs text-muted-foreground">Parsing…</p>}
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
        <div className="max-h-56 overflow-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted text-left">
              <tr>
                <th className="px-2 py-1">Check</th>
                <th className="px-2 py-1">Key</th>
                <th className="px-2 py-1">Options</th>
              </tr>
            </thead>
            <tbody>
              {preview.checks.map((c) => (
                <tr key={c.name} className="border-t">
                  <td className="px-2 py-1 font-mono">{c.name}</td>
                  <td className="px-2 py-1 font-mono">{c.keyColumns.join(', ') || '—'}</td>
                  <td className="px-2 py-1">{checkFlags(c).join(' · ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {preview.checks.length} check{preview.checks.length === 1 ? '' : 's'} found
      </p>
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

export function IssueList({ issues, kind }: { issues: Issue[]; kind: 'error' | 'warning' }) {
  if (!issues.length) return null;
  return (
    <ul
      className={cn(
        'space-y-0.5 rounded-md border p-2 text-xs',
        kind === 'error' ? 'border-status-fail/40 bg-status-fail-bg text-status-fail' : 'border-status-error/40 bg-status-error-bg text-status-error',
      )}
    >
      {issues.map((i, n) => (
        <li key={n}>
          <span className="font-semibold">{kind === 'error' ? 'Error' : 'Warning'}</span>
          {i.side ? ` (${i.side.toLowerCase()})` : ''}
          {i.line ? `, line ${i.line}` : ''}
          {i.check ? ` [${i.check}]` : ''}: {i.message}
        </li>
      ))}
    </ul>
  );
}
