'use client';

import { ArrowLeft, ArrowRight, Check, CheckCircle2, Loader2, MonitorSmartphone, Pencil, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from 'cn';
import { ConnectionForm, storedTest, type LastTest } from '@/components/ConnectionForm';
import { EngineTag } from '@/components/EngineTag';
import { Field } from '@/components/forms/Field';
import { ScheduleForm } from '@/components/ScheduleForm';
import { IssueList, SqlFilePicker } from '@/components/SqlFilePicker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import type { SqlFileValue, SqlParseResponse } from '@/lib/api-types';
import { api, detailLines } from '@/lib/client-api';
import { emptyConnectionState, NO_SAVED_SECRETS, toConnectionPayload, validateConnectionForm, type ConnectionFormState } from '@/lib/connection-form';
import { connectionTarget, ENGINE_LABELS } from '@/lib/format';
import { HELP_LINKS } from '@/lib/help-links';
import type { ScheduleConfig } from '@/lib/schedule';
import { scheduleConfigSchema } from '@/lib/validation/schedule';
import { isValidTimezone } from '@/lib/validation/project';

const W = t.wizard;
type Step = 0 | 1 | 2 | 3;
type Side = 'SOURCE' | 'TARGET';

/**
 * New project wizard (DESIGN_SPEC §6.2): 1 Project · 2 Source database · 3 Target database ·
 * 4 Schedule & review. Same API call and validation as before; only the flow changed.
 */
export function NewProjectForm({ buId, buSlug, defaultTimezone, oracleEnabled }: { buId: string; buSlug: string; defaultTimezone: string; oracleEnabled: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<Step>(0);
  const [reached, setReached] = useState<Step>(0);
  const [attempted, setAttempted] = useState<Record<Step, boolean>>({ 0: false, 1: false, 2: false, 3: false });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [source, setSource] = useState<ConnectionFormState>(() => emptyConnectionState('SOURCE'));
  const [target, setTarget] = useState<ConnectionFormState>(() => emptyConnectionState('TARGET'));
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
    const tgt = sameFile ? null : targetFile;
    const ctrl = new AbortController();
    api<SqlParseResponse>('/api/sql/parse', { body: { source: sourceFile.content, target: tgt?.content ?? null }, signal: ctrl.signal })
      .then((data) => setPairResult({ source: sourceFile, target: tgt, data }))
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [sourceFile, targetFile, sameFile]);

  // Move focus to the new step's heading so screen readers announce it (§8).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  const nameError = !name.trim() ? W.nameRequired : undefined;
  const fileError = (side: Side): string | undefined => {
    if (side === 'TARGET' && sameFile) return undefined;
    const file = side === 'SOURCE' ? sourceFile : targetFile;
    if (!file) return W.needFile;
    if (parsedOk[side] === false) return W.fileErrors;
    return undefined;
  };
  const stepErrors = (s: Step): number => {
    if (s === 0) return nameError ? 1 : 0;
    if (s === 1) return Object.keys(sourceErrors).length + (fileError('SOURCE') ? 1 : 0);
    if (s === 2) return Object.keys(targetErrors).length + (fileError('TARGET') ? 1 : 0) + (pairing?.pairing.errors.length ? 1 : 0);
    return (scheduleConfigSchema.safeParse(schedule).success ? 0 : 1) + (isValidTimezone(timezone) ? 0 : 1);
  };
  const stepReady = (s: Step) => stepErrors(s) === 0 && (s !== 1 || parsedOk.SOURCE === true) && (s !== 2 || ((sameFile || parsedOk.TARGET === true) && Boolean(pairing)));
  const allReady = ([0, 1, 2, 3] as const).every(stepReady);

  function go(next: Step) {
    setStep(next);
    setReached((r) => (next > r ? next : r));
  }

  function continueFrom(s: Step) {
    setAttempted((a) => ({ ...a, [s]: true }));
    if (s === 0) setNameTouched(true);
    if (!stepReady(s)) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-wizard-step] [aria-invalid="true"]')?.focus());
      return;
    }
    go((s + 1) as Step);
  }

  async function submit() {
    setAttempted((a) => ({ ...a, 3: true }));
    if (!allReady) {
      const firstBad = ([0, 1, 2, 3] as const).find((s) => !stepReady(s));
      if (firstBad !== undefined && firstBad !== 3) {
        setAttempted((a) => ({ ...a, [firstBad]: true }));
        go(firstBad);
      }
      return;
    }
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
          source: { connection: toConnectionPayload(source), sqlFile: sourceFile, lastTest: storedTest(tests.SOURCE) },
          target: { connection: toConnectionPayload(target), sqlFile: sameFile ? null : targetFile, lastTest: storedTest(tests.TARGET) },
        },
      });
      router.push(`/bu/${buSlug}/projects/${id}`);
      router.refresh();
    } catch (e) {
      setSubmitError({ message: e instanceof Error ? e.message : String(e), lines: detailLines((e as { details?: unknown }).details) });
      setSubmitting(false);
    }
  }

  const side: Side | null = step === 1 ? 'SOURCE' : step === 2 ? 'TARGET' : null;
  const untested = side !== null && !tests[side]?.ok;
  const errorsHere = attempted[step] ? stepErrors(step) : 0;

  return (
    <div className="space-y-6">
      <p className="flex items-center gap-2 rounded-md border bg-surface-sunken px-3 py-2 text-sm text-muted-foreground md:hidden">
        <MonitorSmartphone className="size-4 shrink-0" aria-hidden />
        {W.smallScreen}
      </p>

      <StepIndicator step={step} reached={reached} ready={stepReady} onSelect={go} />

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 3) void submit();
          else continueFrom(step);
        }}
        className="rounded-md border bg-surface"
      >
        <div data-wizard-step className="space-y-6 p-6">
          <header>
            <p className="text-xs font-medium text-muted-foreground">{W.stepOf(step + 1, 4)}</p>
            <h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold outline-none">
              {W.steps[step]}
            </h2>
            {step === 1 ? <p className="mt-1 text-sm text-muted-foreground">{W.sourceIntro}</p> : null}
            {step === 2 ? <p className="mt-1 text-sm text-muted-foreground">{W.targetIntro}</p> : null}
          </header>

          {step === 0 && (
            <div className="max-w-xl space-y-5">
              <Field label={W.name} id="project-name" required hint={W.nameHint} error={nameTouched || attempted[0] ? nameError : undefined}>
                <Input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => setNameTouched(true)} autoFocus />
              </Field>
              <Field label={<>{W.description} <span className="text-xs font-normal text-muted-foreground">({t.form.optional})</span></>} id="project-description" hint={W.descriptionHint}>
                <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
              </Field>
            </div>
          )}

          {side && (
            <div className="grid gap-8 xl:grid-cols-2">
              <ConnectionForm
                key={side}
                buId={buId}
                role={side}
                value={side === 'SOURCE' ? source : target}
                onChange={side === 'SOURCE' ? setSource : setTarget}
                errors={side === 'SOURCE' ? sourceErrors : targetErrors}
                showErrors={attempted[step]}
                saved={NO_SAVED_SECRETS}
                lastTest={tests[side]}
                onTested={(r) => setTests((x) => ({ ...x, [side]: r }))}
                oracleEnabled={oracleEnabled}
              />
              <div className="space-y-4 xl:border-l xl:pl-8">
                <p className="text-xs text-muted-foreground">
                  {W.checksFileHint}{' '}
                  <a href={HELP_LINKS.checksFormat} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                    {W.formatGuide}
                  </a>
                </p>
                {side === 'TARGET' && (
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox checked={sameFile} onCheckedChange={(v) => setSameFile(Boolean(v))} className="mt-0.5" />
                    <span>
                      <span className="font-medium">{W.sameFile}</span>
                      <span className="block text-xs text-muted-foreground">{W.sameFileHint}</span>
                    </span>
                  </label>
                )}
                {side === 'SOURCE' ? (
                  <SqlFilePicker value={sourceFile} onChange={setSourceFile} onParsed={(ok) => setParsedOk((p) => ({ ...p, SOURCE: ok }))} error={attempted[1] ? fileError('SOURCE') : undefined} />
                ) : !sameFile ? (
                  <SqlFilePicker value={targetFile} onChange={setTargetFile} onParsed={(ok) => setParsedOk((p) => ({ ...p, TARGET: ok }))} error={attempted[2] ? fileError('TARGET') : undefined} />
                ) : null}
                {side === 'TARGET' && pairing ? <PairingStatus pairing={pairing} /> : null}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="grid gap-8 xl:grid-cols-2">
              <section aria-labelledby="schedule-title" className="space-y-4">
                <h3 id="schedule-title" className="font-semibold">
                  {W.scheduleTitle}
                </h3>
                <ScheduleForm
                  value={schedule}
                  onChange={setSchedule}
                  timezone={timezone}
                  onTimezoneChange={setTimezone}
                  snowflake={source.engine === 'SNOWFLAKE' || target.engine === 'SNOWFLAKE'}
                  showErrors={attempted[3]}
                />
              </section>
              <section aria-labelledby="review-title" className="space-y-3">
                <h3 id="review-title" className="font-semibold">
                  {W.review}
                </h3>
                <p className="text-sm text-muted-foreground">{W.reviewIntro}</p>
                <ReviewCard title={W.steps[0]} ok={stepReady(0)} onEdit={() => go(0)}>
                  <p className="font-medium">{name || t.common.none}</p>
                  <p className="text-muted-foreground">{description || W.noDescription}</p>
                </ReviewCard>
                {(['SOURCE', 'TARGET'] as const).map((r, i) => {
                  const c = r === 'SOURCE' ? source : target;
                  const test = tests[r];
                  const file = r === 'SOURCE' ? sourceFile : sameFile ? sourceFile : targetFile;
                  return (
                    <ReviewCard key={r} title={W.steps[i + 1]} ok={stepReady((i + 1) as Step)} onEdit={() => go((i + 1) as Step)}>
                      <p className="flex items-center gap-2 font-medium">
                        <EngineTag engine={c.engine} /> {c.label || t.common.none}
                        <span className="font-normal text-muted-foreground">· {ENGINE_LABELS[c.engine]}</span>
                      </p>
                      <p className="truncate font-mono text-xs">{connectionTarget({ engine: c.engine, host: c.host || null, port: Number(c.port) || null, database: c.database, sfAccount: c.sfAccount })}</p>
                      <p className="flex items-center gap-1.5">
                        {test?.ok ? <CheckCircle2 className="size-4 text-status-pass" aria-hidden /> : test ? <XCircle className="size-4 text-status-fail" aria-hidden /> : null}
                        <span className={test ? (test.ok ? 'text-status-pass' : 'text-status-fail') : 'text-muted-foreground'}>{test ? (test.ok ? test.message : t.conn.testFailed) : W.untested}</span>
                      </p>
                      <p className="text-muted-foreground">
                        {r === 'TARGET' && sameFile ? W.sameFile : (file?.fileName ?? W.needFile)}
                        {r === 'SOURCE' && pairing ? ` · ${W.checksCount(pairing.source.checks)}` : ''}
                      </p>
                    </ReviewCard>
                  );
                })}
              </section>
            </div>
          )}

          {submitError && (
            <div role="alert" className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-3 text-sm">
              <p className="font-semibold text-status-fail">{submitError.message}</p>
              {submitError.lines.length > 0 && (
                <ul className="mt-1 list-inside list-disc text-xs">
                  {submitError.lines.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <footer className="flex flex-col-reverse gap-3 border-t bg-surface-sunken/50 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            {step > 0 ? (
              <Button type="button" variant="outline" onClick={() => go((step - 1) as Step)}>
                <ArrowLeft aria-hidden />
                {W.back}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={() => router.push(`/bu/${buSlug}/projects`)}>
              {W.cancel}
            </Button>
          </div>
          <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
            <p role="status" aria-live="polite" className="text-sm text-status-fail sm:text-right">
              {errorsHere ? W.fixErrors(errorsHere) : null}
            </p>
            {side && untested ? (
              <>
                <p className="max-w-sm text-xs text-muted-foreground sm:text-right">{W.testFirst}</p>
                <Button type="submit" variant="outline">
                  {W.continueUntested}
                  <ArrowRight aria-hidden />
                </Button>
              </>
            ) : step < 3 ? (
              <Button type="submit">
                {W.continue}
                <ArrowRight aria-hidden />
              </Button>
            ) : (
              <Button type="submit" disabled={submitting}>
                {submitting ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
                {submitting ? W.creating : W.create}
              </Button>
            )}
          </div>
        </footer>
      </form>
    </div>
  );
}

function StepIndicator({ step, reached, ready, onSelect }: { step: Step; reached: Step; ready: (s: Step) => boolean; onSelect: (s: Step) => void }) {
  return (
    <nav aria-label={W.title}>
      <ol className="grid grid-cols-4 gap-2">
        {W.steps.map((label, i) => {
          const s = i as Step;
          const current = s === step;
          const done = s < step || (s <= reached && s !== step && ready(s));
          const clickable = s <= reached && !current;
          const inner = (
            <>
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-full border-2 text-xs font-semibold tabular-nums',
                  current ? 'border-brand bg-brand text-on-brand' : done ? 'border-brand bg-brand-tint text-brand' : 'border-border-strong text-muted-foreground',
                )}
                aria-hidden
              >
                {done && !current ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
              </span>
              <span className={cn('hidden truncate text-sm sm:inline', current ? 'font-semibold' : 'text-muted-foreground')}>{label}</span>
              <span className="sr-only">
                {`${W.stepOf(i + 1, 4)}: ${label}`}
                {current ? `, ${W.current}` : done ? `, ${W.completed}` : ''}
              </span>
            </>
          );
          return (
            <li key={label} className={cn('border-t-4 pt-2', current || done ? 'border-brand' : 'border-border')} aria-current={current ? 'step' : undefined}>
              {clickable ? (
                <button type="button" onClick={() => onSelect(s)} className="flex w-full items-center gap-2 rounded-sm text-left hover:underline">
                  {inner}
                </button>
              ) : (
                <span className="flex items-center gap-2">{inner}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function PairingStatus({ pairing }: { pairing: SqlParseResponse }) {
  const blocked = pairing.pairing.errors.length > 0;
  const total = Math.max(pairing.source.checks, pairing.target?.checks ?? pairing.source.checks);
  return (
    <div className="space-y-2" role="status">
      {blocked ? (
        <p className="flex items-center gap-2 text-sm font-semibold text-status-fail">
          <XCircle className="size-4" aria-hidden />
          {W.pairingBlocked}
        </p>
      ) : (
        <p className="flex items-center gap-2 rounded-md border border-l-4 border-l-status-pass bg-status-pass-bg px-3 py-2 text-sm font-medium text-status-pass">
          <CheckCircle2 className="size-4" aria-hidden />
          {pairing.pairing.reusedSourceForTarget ? `${W.pairingSame} · ${W.checksCount(pairing.source.checks)}` : W.pairing(total, total)}
        </p>
      )}
      <IssueList issues={pairing.pairing.errors} kind="error" />
      <IssueList issues={pairing.pairing.warnings} kind="warning" />
    </div>
  );
}

function ReviewCard({ title, ok, onEdit, children }: { title: string; ok: boolean; onEdit: () => void; children: ReactNode }) {
  return (
    <div className={cn('rounded-md border bg-surface p-4 text-sm', !ok && 'border-l-4 border-l-status-fail')}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {ok ? <CheckCircle2 className="size-3.5 text-status-pass" aria-hidden /> : <XCircle className="size-3.5 text-status-fail" aria-hidden />}
          {title}
        </h4>
        <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={onEdit} aria-label={W.editStep(title)}>
          <Pencil aria-hidden />
          {W.edit}
        </Button>
      </div>
      <div className="space-y-1">{children}</div>
    </div>
  );
}
