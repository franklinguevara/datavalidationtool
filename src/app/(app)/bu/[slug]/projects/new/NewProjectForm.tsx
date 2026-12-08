'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ConnectionForm, type LastTest } from '@/components/ConnectionForm';
import { ScheduleForm } from '@/components/ScheduleForm';
import { IssueList, SqlFilePicker } from '@/components/SqlFilePicker';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { SqlFileValue, SqlParseResponse } from '@/lib/api-types';
import { api, detailLines } from '@/lib/client-api';
import {
  emptyConnectionState,
  NO_SAVED_SECRETS,
  toConnectionPayload,
  validateConnectionForm,
  type ConnectionFormState,
} from '@/lib/connection-form';
import type { ScheduleConfig } from '@/lib/schedule';
import { scheduleConfigSchema } from '@/lib/validation/schedule';
import { isValidTimezone } from '@/lib/validation/project';

export function NewProjectForm({
  buId,
  buSlug,
  defaultTimezone,
  oracleEnabled,
}: {
  buId: string;
  buSlug: string;
  defaultTimezone: string;
  oracleEnabled: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState<ConnectionFormState>(() => emptyConnectionState('SOURCE'));
  const [target, setTarget] = useState<ConnectionFormState>(() => emptyConnectionState('TARGET'));
  const [dirty, setDirty] = useState({ name: false, SOURCE: false, TARGET: false });
  const [tests, setTests] = useState<{ SOURCE: LastTest; TARGET: LastTest }>({ SOURCE: null, TARGET: null });
  const [sourceFile, setSourceFile] = useState<SqlFileValue | null>(null);
  const [targetFile, setTargetFile] = useState<SqlFileValue | null>(null);
  const [sameFile, setSameFile] = useState(false);
  const [parsedOk, setParsedOk] = useState<{ SOURCE: boolean | null; TARGET: boolean | null }>({ SOURCE: null, TARGET: null });
  const [pairResult, setPairResult] = useState<{ source: SqlFileValue; target: SqlFileValue | null; data: SqlParseResponse } | null>(null);
  const [schedule, setSchedule] = useState<ScheduleConfig>({ type: 'MANUAL' });
  const [timezone, setTimezone] = useState(defaultTimezone);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; lines: string[] } | null>(null);

  const sourceErrors = useMemo(() => validateConnectionForm(source, NO_SAVED_SECRETS), [source]);
  const targetErrors = useMemo(() => validateConnectionForm(target, NO_SAVED_SECRETS), [target]);

  // Pair the two files as soon as both sides are known (SPEC §5.3). A result only counts for the files it was computed from.
  const pairTarget = sameFile ? null : targetFile;
  const pairReady = Boolean(sourceFile && (sameFile || targetFile));
  const pairing = pairReady && pairResult?.source === sourceFile && pairResult.target === pairTarget ? pairResult.data : null;
  useEffect(() => {
    if (!sourceFile || (!sameFile && !targetFile)) return;
    const target = sameFile ? null : targetFile;
    const ctrl = new AbortController();
    api<SqlParseResponse>('/api/sql/parse', { body: { source: sourceFile.content, target: target?.content ?? null }, signal: ctrl.signal })
      .then((data) => setPairResult({ source: sourceFile, target, data }))
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [sourceFile, targetFile, sameFile]);

  const missing: string[] = [];
  if (!name.trim()) missing.push('Project: name is required');
  for (const [label, errs] of [
    ['Source database', sourceErrors],
    ['Target database', targetErrors],
  ] as const) {
    const first = Object.values(errs)[0];
    if (first) missing.push(`${label}: ${first}${Object.keys(errs).length > 1 ? ` (+${Object.keys(errs).length - 1} more)` : ''}`);
  }
  if (!sourceFile) missing.push('Source database: upload the queries file');
  else if (parsedOk.SOURCE === false) missing.push('Source database: the queries file has errors');
  if (!sameFile) {
    if (!targetFile) missing.push('Target database: upload the queries file, or tick "Use the same queries file as source"');
    else if (parsedOk.TARGET === false) missing.push('Target database: the queries file has errors');
  }
  if (pairing?.pairing.errors.length) missing.push('Source and target checks do not pair (see the errors above)');
  if (!scheduleConfigSchema.safeParse(schedule).success) missing.push('Schedule: fix the schedule');
  if (!isValidTimezone(timezone)) missing.push('Schedule: choose a valid timezone');
  const filesReady = Boolean(pairing) && parsedOk.SOURCE !== null && (sameFile || parsedOk.TARGET !== null);
  const canSubmit = missing.length === 0 && filesReady && !submitting;

  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const { id } = await api<{ id: string }>('/api/projects', {
        body: {
          buId,
          name,
          description: description || null,
          timezone,
          schedule,
          source: { connection: toConnectionPayload(source), sqlFile: sourceFile, lastTest: tests.SOURCE },
          target: { connection: toConnectionPayload(target), sqlFile: sameFile ? null : targetFile, lastTest: tests.TARGET },
        },
      });
      router.push(`/bu/${buSlug}/projects/${id}`);
      router.refresh();
    } catch (e) {
      setSubmitError({
        message: e instanceof Error ? e.message : String(e),
        lines: detailLines((e as { details?: unknown }).details),
      });
      setSubmitting(false);
    }
  }

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) void submit();
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>1. Project</CardTitle>
        </CardHeader>
        <CardContent className="grid max-w-2xl gap-3">
          <div className="space-y-1">
            <Label htmlFor="project-name">Name</Label>
            <Input
              id="project-name"
              value={name}
              aria-invalid={(dirty.name && !name.trim()) || undefined}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => setDirty((d) => ({ ...d, name: true }))}
            />
            {dirty.name && !name.trim() && <p className="text-xs text-status-fail">Project name is required</p>}
          </div>
          <div className="space-y-1">
            <Label htmlFor="project-description">Description (optional)</Label>
            <Textarea id="project-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </CardContent>
      </Card>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">2. Databases</h2>
        <div className="grid gap-4 lg:grid-cols-2">
          {(['SOURCE', 'TARGET'] as const).map((role) => {
            const value = role === 'SOURCE' ? source : target;
            const setValue = role === 'SOURCE' ? setSource : setTarget;
            return (
              <Card key={role}>
                <CardHeader>
                  <CardTitle>{role === 'SOURCE' ? 'Source database' : 'Target database'}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-5">
                  <ConnectionForm
                    buId={buId}
                    role={role}
                    value={value}
                    onChange={(v) => {
                      setValue(v);
                      setDirty((d) => ({ ...d, [role]: true }));
                    }}
                    errors={role === 'SOURCE' ? sourceErrors : targetErrors}
                    showErrors={dirty[role]}
                    saved={NO_SAVED_SECRETS}
                    lastTest={tests[role]}
                    onTested={(r) => {
                      setTests((t) => ({ ...t, [role]: r }));
                      if (r) setDirty((d) => ({ ...d, [role]: true }));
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
                  {role === 'SOURCE' ? (
                    <SqlFilePicker value={sourceFile} onChange={setSourceFile} onParsed={(ok) => setParsedOk((p) => ({ ...p, SOURCE: ok }))} />
                  ) : (
                    !sameFile && (
                      <SqlFilePicker value={targetFile} onChange={setTargetFile} onParsed={(ok) => setParsedOk((p) => ({ ...p, TARGET: ok }))} />
                    )
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
        {pairing && (
          <div className="space-y-2">
            <IssueList issues={pairing.pairing.errors} kind="error" />
            <IssueList issues={pairing.pairing.warnings} kind="warning" />
            {!pairing.pairing.errors.length && (
              <p className="text-sm text-status-pass">
                ✓ {pairing.checks.length} check{pairing.checks.length === 1 ? '' : 's'} pair between source and target
                {pairing.pairing.reusedSourceForTarget ? ' (the same SQL runs on both sides)' : ''}.
              </p>
            )}
          </div>
        )}
      </section>

      <Card>
        <CardHeader>
          <CardTitle>3. Schedule</CardTitle>
        </CardHeader>
        <CardContent>
          <ScheduleForm
            value={schedule}
            onChange={setSchedule}
            timezone={timezone}
            onTimezoneChange={setTimezone}
            snowflake={source.engine === 'SNOWFLAKE' || target.engine === 'SNOWFLAKE'}
          />
        </CardContent>
      </Card>

      <div className="space-y-3 border-t pt-4">
        {submitError && (
          <div role="alert" className="rounded-md border border-status-fail/40 bg-status-fail-bg p-3 text-sm text-status-fail">
            <p className="font-medium">{submitError.message}</p>
            {submitError.lines.length > 0 && (
              <ul className="mt-1 list-inside list-disc text-xs">
                {submitError.lines.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {missing.length > 0 && (
          <div className="text-sm text-muted-foreground">
            <p>To create the project:</p>
            <ul className="list-inside list-disc text-xs">
              {missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Connection tests are recommended but not required to save.</p>
        <div className="flex gap-2">
          <Button type="submit" disabled={!canSubmit}>
            {submitting ? 'Creating…' : 'Create project'}
          </Button>
          <Button type="button" variant="ghost" onClick={() => router.push(`/bu/${buSlug}/projects`)}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}
