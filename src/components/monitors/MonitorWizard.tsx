'use client';

import { ENGINE_LABELS } from '@/lib/format';
import { AlertTriangle, ArrowLeft, ArrowRight, ArrowRightLeft, Check, CheckCircle2, ExternalLink, Loader2, Pencil, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { EngineTag } from '@/components/EngineTag';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { ScheduleForm } from '@/components/ScheduleForm';
import { formatWindow } from '@/components/report/windowText';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { ApiError, api } from '@/lib/client-api';
import { formatDateTime, formatRelative } from '@/lib/format';
import { validateMonitor, type MonitorIssue } from '@/lib/monitors/validate';
import { nextRunTimes, toCronExpressions, type ScheduleConfig } from '@/lib/schedule';
import { monitorInputSchema, type MonitorInput } from '@/lib/validation/monitor';
import { monitorWindow, type ScheduleType } from '@/lib/windows';
import { minutesText, scheduleText, stepOfPath, windowText } from './monitor-text';

const W = t.monitors.wizard;
const STEPS = W.steps.length; // 5 steps + review
type Step = 0 | 1 | 2 | 3 | 4 | 5;
const REVIEW: Step = 5;
const NO_FLOWS: WizardFlow[] = [];

export interface WizardConnection {
  id: string;
  name: string;
  engine: string;
  where: string;
}
export interface WizardQuerySet {
  id: string;
  name: string;
  version: number;
  checks: number;
}
export interface WizardRuleSet {
  id: string;
  name: string;
  version: number;
}
/** FH §1: a flow definition the monitor can track (YAML for the browser-side validation). */
export interface WizardFlow {
  id: string;
  name: string;
  version: number;
  yaml: string;
}

interface QuerySetDetail {
  id: string;
  firstUsedEngines: { source?: string; target?: string } | null;
  checks: { name: string; description: string | null; usesWindow: boolean; sourceSql: string; targetSql: string }[];
}

interface FormState {
  name: string;
  description: string;
  sourceConnectionId: string;
  targetConnectionId: string;
  querySetId: string;
  allChecks: boolean;
  checks: string[];
  ruleSetId: string;
  enabled: boolean;
  schedule: ScheduleConfig;
  timezone: string;
  windowMode: 'NONE' | 'PREVIOUS_INTERVAL' | 'ROLLING';
  rollingMinutes: string;
  lagMinutes: string;
  freshnessOn: boolean;
  freshnessSource: string;
  freshnessTarget: string;
  retryEvery: string;
  maxWait: string;
  keepMatchedKeys: boolean;
  upstream: { monitorId: string; condition: 'ON_SUCCESS' | 'ON_COMPLETION' }[];
  bridgeConnectionId: string;
  flowDefinitionId: string;
}

function stateOf(m: MonitorInput): FormState {
  const w = m.window;
  return {
    name: m.name,
    description: m.description ?? '',
    sourceConnectionId: m.sourceConnectionId,
    targetConnectionId: m.targetConnectionId,
    querySetId: m.querySetId,
    allChecks: m.checkSelection === 'ALL',
    checks: m.checkSelection === 'ALL' ? [] : m.checkSelection,
    ruleSetId: m.ruleSetId ?? '',
    enabled: m.enabled,
    schedule: m.schedule as ScheduleConfig,
    timezone: m.timezone,
    windowMode: w.mode,
    rollingMinutes: String(w.mode === 'ROLLING' ? w.rollingMinutes : 60),
    lagMinutes: String(w.mode === 'NONE' ? 0 : w.lagMinutes),
    freshnessOn: Boolean(m.freshness),
    freshnessSource: m.freshness?.sourceSql ?? '',
    freshnessTarget: m.freshness?.targetSql ?? '',
    retryEvery: String(m.freshness?.retryEveryMinutes ?? 15),
    maxWait: String(m.freshness?.maxWaitMinutes ?? 120),
    keepMatchedKeys: m.keepMatchedKeys,
    upstream: m.upstream,
    bridgeConnectionId: m.bridgeConnectionId ?? '',
    flowDefinitionId: m.flowDefinitionId ?? '',
  };
}

const num = (s: string) => (s.trim() === '' ? NaN : Number(s));

/** The body `POST /api/projects/:id/monitors` and `PUT /api/monitors/:id` take. */
function bodyOf(f: FormState): MonitorInput {
  const lag = num(f.lagMinutes);
  return {
    name: f.name,
    description: f.description.trim() || null,
    sourceConnectionId: f.sourceConnectionId,
    targetConnectionId: f.targetConnectionId,
    querySetId: f.querySetId,
    checkSelection: f.allChecks ? 'ALL' : f.checks,
    ruleSetId: f.ruleSetId || null,
    enabled: f.enabled,
    schedule: f.schedule as MonitorInput['schedule'],
    timezone: f.timezone,
    window:
      f.windowMode === 'NONE'
        ? { mode: 'NONE' }
        : f.windowMode === 'ROLLING'
          ? { mode: 'ROLLING', rollingMinutes: num(f.rollingMinutes), lagMinutes: lag }
          : { mode: 'PREVIOUS_INTERVAL', lagMinutes: lag },
    freshness: f.freshnessOn
      ? { sourceSql: f.freshnessSource.trim() || null, targetSql: f.freshnessTarget.trim() || null, retryEveryMinutes: num(f.retryEvery), maxWaitMinutes: num(f.maxWait) }
      : null,
    keepMatchedKeys: f.keepMatchedKeys,
    upstream: f.upstream,
    bridgeConnectionId: f.flowDefinitionId ? f.bridgeConnectionId || null : null,
    flowDefinitionId: f.flowDefinitionId || null,
  };
}

/** Next scheduled runs with the window each binds (client-side, same pure code as the worker). */
function preview(f: FormState, count: number): { at: Date; window: { start: Date; end: Date } | null }[] {
  if (f.schedule.type === 'MANUAL') return [];
  try {
    const crons = toCronExpressions(f.schedule);
    const settings = {
      windowMode: f.windowMode,
      windowConfig: { rollingMinutes: num(f.rollingMinutes) || undefined, lagMinutes: num(f.lagMinutes) || 0 },
      scheduleType: f.schedule.type as ScheduleType,
      cronExpressions: crons,
      timezone: f.timezone,
    };
    return nextRunTimes(crons, f.timezone, count).map((at) => {
      let window: { start: Date; end: Date } | null = null;
      try {
        window = monitorWindow(settings, at);
      } catch {
        window = null;
      }
      return { at, window };
    });
  } catch {
    return [];
  }
}

/**
 * Create / edit monitor (SPEC_MONITORS_AND_RULES §12.3): five steps and a review. Validation runs in the
 * browser with the same pure code as the server (§2.6, schema + `validateMonitor`); the server's answer
 * (400 with issues, or warnings with the save) is shown on the step it belongs to.
 */
export function MonitorWizard({
  mode,
  projectId,
  projectPath,
  monitorId,
  initial,
  connections,
  querySets,
  ruleSets,
  peers,
  projectType = 'MIGRATION_VALIDATION',
  flows = NO_FLOWS,
}: {
  mode: 'create' | 'edit';
  projectId: string;
  projectPath: string;
  monitorId?: string;
  initial: MonitorInput;
  connections: WizardConnection[];
  querySets: WizardQuerySet[];
  ruleSets: WizardRuleSet[];
  peers: { id: string; name: string }[];
  projectType?: 'MIGRATION_VALIDATION' | 'PARALLEL_ENVIRONMENT';
  flows?: WizardFlow[];
}) {
  const parallel = projectType === 'PARALLEL_ENVIRONMENT';
  const router = useRouter();
  const [f, setF] = useState<FormState>(() => stateOf(initial));
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((x) => ({ ...x, [k]: v }));
  const [step, setStep] = useState<Step>(mode === 'edit' ? REVIEW : 0);
  const [reached, setReached] = useState<Step>(mode === 'edit' ? REVIEW : 0);
  const [attempted, setAttempted] = useState<Set<Step>>(new Set());
  const [serverIssues, setServerIssues] = useState<{ key: string; issues: MonitorIssue[] } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The chosen query set's checks (names, window use, SQL for the validator), fetched when it changes.
  const [qs, setQs] = useState<{ id: string; data: QuerySetDetail | null; error: string | null } | null>(null);
  const detail = qs && qs.id === f.querySetId ? qs.data : null;
  useEffect(() => {
    if (!f.querySetId) return;
    const ctrl = new AbortController();
    api<QuerySetDetail>(`/api/query-sets/${f.querySetId}`, { signal: ctrl.signal })
      .then((d) => setQs({ id: d.id, data: d, error: null }))
      .catch((e) => {
        if (!ctrl.signal.aborted) setQs({ id: f.querySetId, data: null, error: e instanceof Error ? e.message : String(e) });
      });
    return () => ctrl.abort();
  }, [f.querySetId]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const body = useMemo(() => bodyOf(f), [f]);
  const bodyKey = JSON.stringify(body);
  const { errors, warnings } = useMemo(() => {
    const parsed = monitorInputSchema.safeParse(body);
    const schemaIssues: MonitorIssue[] = parsed.success ? [] : parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const v = validateMonitor(parsed.success ? parsed.data : body, {
      monitorId: monitorId ?? null,
      connections: connections.map((c) => ({ id: c.id, engine: c.engine })),
      querySet: detail ? { id: detail.id, checks: detail.checks, firstUsedEngines: detail.firstUsedEngines } : null,
      ruleSet: body.ruleSetId ? { id: body.ruleSetId, parses: true } : null,
      monitors: peers,
      edges: [],
      maxDepth: Number.MAX_SAFE_INTEGER,
      projectType,
      flow: flows.find((x) => x.id === body.flowDefinitionId) ?? null,
    });
    // Until the query set's checks have loaded, its own checks are the server's job.
    const local = v.errors.filter((e) => detail || (e.path !== 'querySetId' && e.path !== 'checkSelection'));
    const seen = new Set<string>();
    const errs = [...schemaIssues, ...local].filter((e) => {
      const k = `${e.path}|${e.message}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (serverIssues?.key === bodyKey) errs.push(...serverIssues.issues.filter((s) => !seen.has(`${s.path}|${s.message}`)));
    return { errors: errs, warnings: v.warnings };
  }, [body, bodyKey, detail, connections, peers, monitorId, serverIssues, projectType, flows]);

  const errorsOf = (s: Step) => (s === REVIEW ? errors : errors.filter((e) => stepOfPath(e.path) === s));
  const warningsOf = (s: Step) => (s === REVIEW ? warnings : warnings.filter((e) => stepOfPath(e.path) === s));
  const shown = (s: Step) => (attempted.has(s) || attempted.has(REVIEW) ? errorsOf(s) : []);
  const fieldError = (path: string, s: Step) => shown(s).find((e) => e.path === path || e.path.startsWith(`${path}.`))?.message;

  function go(next: Step) {
    setStep(next);
    setReached((r) => (next > r ? next : r));
  }
  function continueFrom(s: Step) {
    setAttempted((a) => new Set(a).add(s));
    if (errorsOf(s).length) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-wizard-step] [aria-invalid="true"]')?.focus());
      return;
    }
    go((s + 1) as Step);
  }

  async function submit() {
    setAttempted((a) => new Set(a).add(REVIEW));
    if (errors.length) {
      go(stepOfPath(errors[0]!.path));
      return;
    }
    setSubmitting(true);
    try {
      if (mode === 'create') {
        const r = await api<{ id: string; warnings: MonitorIssue[] }>(`/api/projects/${projectId}/monitors`, { body });
        notifySaved(W.created, r.warnings);
        router.push(`${projectPath}/monitors/${r.id}`);
      } else {
        const r = await api<{ warnings: MonitorIssue[] }>(`/api/monitors/${monitorId}`, { method: 'PUT', body });
        notifySaved(W.saved, r.warnings);
        router.push(`${projectPath}/monitors/${monitorId}`);
      }
      router.refresh();
    } catch (e) {
      const issues: MonitorIssue[] = e instanceof ApiError && Array.isArray(e.details) ? (e.details as MonitorIssue[]).filter((d) => d && typeof d.message === 'string').map((d) => ({ path: d.path ?? '', message: d.message })) : [];
      const fallback = { path: e instanceof ApiError && e.code === 'MONITOR_NAME_TAKEN' ? 'name' : '', message: e instanceof Error ? e.message : String(e) };
      const all = issues.length ? issues : [fallback];
      setServerIssues({ key: bodyKey, issues: all });
      go(stepOfPath(all[0]!.path));
    } finally {
      setSubmitting(false);
    }
  }

  const src = connections.find((c) => c.id === f.sourceConnectionId);
  const tgt = connections.find((c) => c.id === f.targetConnectionId);
  const qsRow = querySets.find((q) => q.id === f.querySetId);
  const rsRow = ruleSets.find((r) => r.id === f.ruleSetId);
  const windowChecks = detail?.checks.filter((c) => c.usesWindow && (f.allChecks || f.checks.includes(c.name))).length ?? 0;
  const nextRuns = useMemo(() => preview(f, 5), [f]);
  const errorsHere = step === REVIEW ? (attempted.has(REVIEW) ? errors.length : 0) : shown(step).length;
  const tz = f.timezone;

  return (
    <div className="space-y-6">
      <StepIndicator step={step} reached={reached} hasErrors={(s) => errorsOf(s).length > 0} onSelect={go} />

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (step === REVIEW) void submit();
          else continueFrom(step);
        }}
        className="rounded-md border bg-surface"
      >
        <div data-wizard-step className="space-y-6 p-6">
          <header>
            <p className="text-xs font-medium text-muted-foreground">{W.stepOf(step + 1, STEPS)}</p>
            <h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold outline-none">
              {W.steps[step]}
            </h2>
          </header>

          {step === 0 && (
            <div className="max-w-xl space-y-5">
              <Field label={W.name} id="monitor-name" required hint={W.nameHint} error={fieldError('name', 0)}>
                <Input value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus maxLength={120} />
              </Field>
              <Field label={<>{W.description} <span className="text-xs font-normal text-muted-foreground">({W.optional})</span></>} id="monitor-description" error={fieldError('description', 0)}>
                <Textarea rows={3} value={f.description} onChange={(e) => set('description', e.target.value)} />
              </Field>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              {connections.length < 2 ? (
                <p className="text-sm text-muted-foreground">
                  {W.noConnections}{' '}
                  <Link href={`${projectPath}?tab=connections`} className="font-medium text-brand hover:underline">
                    {W.manageConnections}
                  </Link>
                </p>
              ) : null}
              <div className="grid items-end gap-4 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                <ConnectionPicker id="monitor-source" label={W.source} value={f.sourceConnectionId} onChange={(v) => set('sourceConnectionId', v)} connections={connections} error={fieldError('sourceConnectionId', 1)} />
                <ArrowRight className="mb-2 hidden size-5 text-muted-foreground md:block" aria-hidden />
                <ConnectionPicker id="monitor-target" label={W.target} value={f.targetConnectionId} onChange={(v) => set('targetConnectionId', v)} connections={connections} error={fieldError('targetConnectionId', 1)} />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setF((x) => ({ ...x, sourceConnectionId: x.targetConnectionId, targetConnectionId: x.sourceConnectionId }))}
              >
                <ArrowRightLeft aria-hidden />
                {`${W.source} ⇄ ${W.target}`}
              </Button>
              {parallel ? (
                <div className="max-w-md space-y-2">
                  <Field label={W.bridge} id="monitor-bridge" hint={W.bridgeHint} error={fieldError('bridgeConnectionId', 1)}>
                    <NativeSelect value={f.bridgeConnectionId} onChange={(e) => set('bridgeConnectionId', e.target.value)}>
                      <option value="">{W.noBridge}</option>
                      {connections.map((x) => (
                        <option key={x.id} value={x.id}>
                          {`${x.name} (${ENGINE_LABELS[x.engine] ?? x.engine})`}
                        </option>
                      ))}
                    </NativeSelect>
                  </Field>
                </div>
              ) : null}
              <Issues warnings={warningsOf(1)} />
              <p className="text-sm">
                <Link href={`${projectPath}?tab=connections`} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
                  {W.manageConnections}
                  <ExternalLink className="size-3.5" aria-hidden />
                </Link>
              </p>
            </div>
          )}

          {step === 2 && (
            <div className="max-w-2xl space-y-5">
              {!querySets.length ? (
                <p className="text-sm text-muted-foreground">
                  {W.noQuerySets}{' '}
                  <Link href={`${projectPath}?tab=query-sets`} className="font-medium text-brand hover:underline">
                    {W.manageQuerySets}
                  </Link>
                </p>
              ) : null}
              <Field label={W.querySet} id="monitor-query-set" required error={fieldError('querySetId', 2)}>
                <NativeSelect
                  value={f.querySetId}
                  onChange={(e) => setF((x) => ({ ...x, querySetId: e.target.value, allChecks: true, checks: [] }))}
                >
                  <option value="">{W.pickQuerySet}</option>
                  {querySets.map((q) => (
                    <option key={q.id} value={q.id}>
                      {`${q.name} · v${q.version} · ${t.plural(q.checks, 'check', 'checks')}`}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {f.querySetId ? (
                qs?.id === f.querySetId && qs.error ? (
                  <p role="alert" className="text-sm text-status-fail">
                    {qs.error}
                  </p>
                ) : !detail ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    {W.loadingChecks}
                  </p>
                ) : (
                  <fieldset className="space-y-3">
                    <legend className="sr-only">{W.querySet}</legend>
                    <label className="flex items-center gap-2 text-sm">
                      <input type="radio" name="check-selection" className="accent-brand" checked={f.allChecks} onChange={() => set('allChecks', true)} />
                      {W.allChecks(detail.checks.length)}
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input type="radio" name="check-selection" className="accent-brand" checked={!f.allChecks} onChange={() => setF((x) => ({ ...x, allChecks: false, checks: x.checks.length ? x.checks : detail.checks.map((c) => c.name) }))} />
                      {W.someChecks}
                    </label>
                    {!f.allChecks ? (
                      <div className="space-y-1 rounded-md border p-3" aria-invalid={fieldError('checkSelection', 2) ? true : undefined}>
                        <p className="mb-1 text-xs text-muted-foreground">{W.checksSelected(f.checks.length, detail.checks.length)}</p>
                        <ul className="max-h-72 space-y-1 overflow-y-auto">
                          {detail.checks.map((c) => (
                            <li key={c.name}>
                              <label className="flex items-center gap-2 text-sm">
                                <Checkbox checked={f.checks.includes(c.name)} onCheckedChange={(v) => set('checks', v ? [...f.checks, c.name] : f.checks.filter((n) => n !== c.name))} />
                                <span className="font-mono text-xs">{c.name}</span>
                                {c.usesWindow ? <span className="rounded-sm bg-surface-sunken px-1.5 text-xs text-muted-foreground">{t.monitors.usesWindow}</span> : null}
                              </label>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {fieldError('checkSelection', 2) ? (
                      <p className="text-sm text-status-fail">{fieldError('checkSelection', 2)}</p>
                    ) : null}
                    {windowChecks ? <p className="text-sm text-muted-foreground">{W.windowChecks(windowChecks)}</p> : null}
                  </fieldset>
                )
              ) : null}
              <Issues warnings={warningsOf(2)} />
            </div>
          )}

          {step === 3 && (
            <div className="max-w-xl space-y-4">
              <p className="text-sm text-muted-foreground">{W.rulesHint}</p>
              <Field label={W.ruleSet} id="monitor-rule-set" error={fieldError('ruleSetId', 3)}>
                <NativeSelect value={f.ruleSetId} onChange={(e) => set('ruleSetId', e.target.value)}>
                  <option value="">{W.noRuleSet}</option>
                  {ruleSets.map((r) => (
                    <option key={r.id} value={r.id}>
                      {`${r.name} · v${r.version}`}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {f.ruleSetId ? (
                <Link href={`${projectPath}/rule-sets/${f.ruleSetId}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline" target="_blank" rel="noreferrer">
                  {W.openRuleSet}
                  <ExternalLink className="size-3.5" aria-hidden />
                </Link>
              ) : null}
              {parallel ? (
                <Field label={W.flow} id="monitor-flow" hint={W.flowHint} error={fieldError('flowDefinitionId', 3)}>
                  <NativeSelect value={f.flowDefinitionId} onChange={(e) => set('flowDefinitionId', e.target.value)}>
                    <option value="">{W.noFlow}</option>
                    {flows.map((x) => (
                      <option key={x.id} value={x.id}>
                        {`${x.name} · v${x.version}`}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              ) : null}
              <Issues warnings={warningsOf(3)} />
            </div>
          )}

          {step === 4 && (
            <div className="grid gap-8 xl:grid-cols-2">
              <div className="space-y-6">
                <section aria-labelledby="w-schedule" className="space-y-3">
                  <h3 id="w-schedule" className="font-semibold">
                    {W.schedule}
                  </h3>
                  <ScheduleForm
                    value={f.schedule}
                    onChange={(v) => set('schedule', v)}
                    timezone={f.timezone}
                    onTimezoneChange={(v) => set('timezone', v)}
                    snowflake={src?.engine === 'SNOWFLAKE' || tgt?.engine === 'SNOWFLAKE'}
                    showErrors={attempted.has(4)}
                  />
                  {fieldError('schedule', 4) || fieldError('timezone', 4) ? <p className="text-sm text-status-fail">{fieldError('schedule', 4) ?? fieldError('timezone', 4)}</p> : null}
                </section>
                <section aria-labelledby="w-after" className="space-y-2">
                  <h3 id="w-after" className="font-semibold">
                    {W.runAfter}
                  </h3>
                  <p className="text-sm text-muted-foreground">{W.runAfterHint}</p>
                  {!peers.length ? (
                    <p className="text-sm text-muted-foreground">{W.noPeers}</p>
                  ) : (
                    <ul className="space-y-2">
                      {peers.map((p) => {
                        const link = f.upstream.find((u) => u.monitorId === p.id);
                        return (
                          <li key={p.id} className="flex flex-wrap items-center gap-3 text-sm">
                            <label className="flex min-w-48 items-center gap-2">
                              <Checkbox
                                checked={Boolean(link)}
                                onCheckedChange={(v) => set('upstream', v ? [...f.upstream, { monitorId: p.id, condition: 'ON_SUCCESS' }] : f.upstream.filter((u) => u.monitorId !== p.id))}
                              />
                              {p.name}
                            </label>
                            {link ? (
                              <NativeSelect
                                aria-label={`${W.condition}: ${p.name}`}
                                className="w-auto"
                                value={link.condition}
                                onChange={(e) => set('upstream', f.upstream.map((u) => (u.monitorId === p.id ? { ...u, condition: e.target.value as 'ON_SUCCESS' | 'ON_COMPLETION' } : u)))}
                              >
                                <option value="ON_SUCCESS">{t.monitors.lineage.conditions.ON_SUCCESS}</option>
                                <option value="ON_COMPLETION">{t.monitors.lineage.conditions.ON_COMPLETION}</option>
                              </NativeSelect>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {fieldError('upstream', 4) ? <p className="text-sm text-status-fail">{fieldError('upstream', 4)}</p> : null}
                </section>
              </div>
              <div className="space-y-6">
                <section aria-labelledby="w-window" className="space-y-3">
                  <h3 id="w-window" className="font-semibold">
                    {W.window}
                  </h3>
                  <p className="text-sm text-muted-foreground">{W.windowHint}</p>
                  <fieldset className="space-y-2">
                    <legend className="sr-only">{W.window}</legend>
                    {(['NONE', 'PREVIOUS_INTERVAL', 'ROLLING'] as const).map((mode) => (
                      <label key={mode} className="flex items-center gap-2 text-sm">
                        <input type="radio" name="window-mode" className="accent-brand" checked={f.windowMode === mode} onChange={() => set('windowMode', mode)} />
                        {W.windowModes[mode]}
                      </label>
                    ))}
                  </fieldset>
                  {f.windowMode !== 'NONE' ? (
                    <div className="grid gap-4 sm:grid-cols-2">
                      {f.windowMode === 'ROLLING' ? (
                        <Field label={W.rollingMinutes} id="w-rolling" error={fieldError('window.rollingMinutes', 4)}>
                          <Input type="number" min={1} inputMode="numeric" value={f.rollingMinutes} onChange={(e) => set('rollingMinutes', e.target.value)} />
                        </Field>
                      ) : null}
                      <Field label={W.lagMinutes} id="w-lag" hint={W.lagHint} error={fieldError('window.lagMinutes', 4)}>
                        <Input type="number" min={0} inputMode="numeric" value={f.lagMinutes} onChange={(e) => set('lagMinutes', e.target.value)} />
                      </Field>
                    </div>
                  ) : null}
                  {f.windowMode !== 'NONE' ? (
                    <p className="rounded-md border bg-surface-sunken px-3 py-2 text-sm" aria-live="polite">
                      {nextRuns[0]?.window ? W.example(formatDateTime(nextRuns[0].at, tz), formatWindow({ start: nextRuns[0].window.start.toISOString(), end: nextRuns[0].window.end.toISOString() }, tz)) : W.exampleNone}
                      {f.upstream.length ? <span className="block text-muted-foreground">{W.exampleInherited}</span> : null}
                    </p>
                  ) : null}
                  <Issues warnings={warningsOf(4).filter((w) => w.path === 'window')} />
                </section>
                <section aria-labelledby="w-fresh" className="space-y-3">
                  <h3 id="w-fresh" className="font-semibold">
                    {W.freshness}
                  </h3>
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={f.freshnessOn} onCheckedChange={(v) => set('freshnessOn', Boolean(v))} />
                    {W.freshnessToggle}
                  </label>
                  {f.freshnessOn ? (
                    <div className="space-y-4">
                      <p className="text-sm text-muted-foreground">{W.freshnessHint}</p>
                      <Field label={W.freshnessSource} id="w-fresh-src" error={fieldError('freshness.sourceSql', 4)}>
                        <Textarea rows={3} className="font-mono text-xs" value={f.freshnessSource} onChange={(e) => set('freshnessSource', e.target.value)} />
                      </Field>
                      <Field label={W.freshnessTarget} id="w-fresh-tgt" error={fieldError('freshness.targetSql', 4)}>
                        <Textarea rows={3} className="font-mono text-xs" value={f.freshnessTarget} onChange={(e) => set('freshnessTarget', e.target.value)} />
                      </Field>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field label={W.retryEvery} id="w-retry" error={fieldError('freshness.retryEveryMinutes', 4)}>
                          <Input type="number" min={1} inputMode="numeric" value={f.retryEvery} onChange={(e) => set('retryEvery', e.target.value)} />
                        </Field>
                        <Field label={W.maxWait} id="w-maxwait" error={fieldError('freshness.maxWaitMinutes', 4)}>
                          <Input type="number" min={1} inputMode="numeric" value={f.maxWait} onChange={(e) => set('maxWait', e.target.value)} />
                        </Field>
                      </div>
                    </div>
                  ) : null}
                </section>
                <section aria-labelledby="w-keys" className="space-y-1">
                  <h3 id="w-keys" className="sr-only">
                    {W.keepMatchedKeys}
                  </h3>
                  <label className="flex items-start gap-2 text-sm">
                    <Checkbox className="mt-0.5" checked={f.keepMatchedKeys} onCheckedChange={(v) => set('keepMatchedKeys', Boolean(v))} />
                    <span>
                      <span className="font-medium">{W.keepMatchedKeys}</span>
                      <span className="block text-xs text-muted-foreground">{W.keepMatchedKeysHint}</span>
                    </span>
                  </label>
                </section>
              </div>
            </div>
          )}

          {step === REVIEW && (
            <div className="grid gap-6 xl:grid-cols-2">
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">{W.reviewIntro}</p>
                <ReviewCard title={W.steps[0]} ok={!errorsOf(0).length} onEdit={() => go(0)}>
                  <p className="font-medium">{f.name || W.none}</p>
                  {f.description ? <p className="text-muted-foreground">{f.description}</p> : null}
                </ReviewCard>
                <ReviewCard title={W.steps[1]} ok={!errorsOf(1).length} onEdit={() => go(1)}>
                  <p className="flex flex-wrap items-center gap-1.5">
                    {src ? <EngineTag engine={src.engine} /> : null}
                    {src?.name ?? W.none}
                    <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                    <span className="sr-only">{t.monitors.lineage.arrow}</span>
                    {tgt ? <EngineTag engine={tgt.engine} /> : null}
                    {tgt?.name ?? W.none}
                  </p>
                  {f.flowDefinitionId && f.bridgeConnectionId ? <p className="text-muted-foreground">{`${W.bridge}: ${connections.find((c) => c.id === f.bridgeConnectionId)?.name ?? W.none}`}</p> : null}
                </ReviewCard>
                <ReviewCard title={W.steps[2]} ok={!errorsOf(2).length} onEdit={() => go(2)}>
                  <p>{qsRow ? `${qsRow.name} · v${qsRow.version}` : W.none}</p>
                  <p className="text-muted-foreground">{f.allChecks ? W.allChecks(detail?.checks.length ?? qsRow?.checks ?? 0) : W.checksSelected(f.checks.length, detail?.checks.length ?? qsRow?.checks ?? 0)}</p>
                </ReviewCard>
                <ReviewCard title={W.steps[3]} ok={!errorsOf(3).length} onEdit={() => go(3)}>
                  <p>{rsRow ? `${rsRow.name} · v${rsRow.version}` : W.noRuleSet}</p>
                  {f.flowDefinitionId ? <p>{`${W.flow}: ${flows.find((x) => x.id === f.flowDefinitionId)?.name ?? W.none}`}</p> : null}
                </ReviewCard>
                <ReviewCard title={W.steps[4]} ok={!errorsOf(4).length} onEdit={() => go(4)}>
                  <ReviewWhen f={f} peers={peers} />
                </ReviewCard>
              </div>
              <div className="space-y-3">
                <h3 className="font-semibold">{W.nextRuns}</h3>
                {nextRuns.length ? (
                  <ol className="space-y-1 text-sm tabular-nums">
                    {nextRuns.map((r) => (
                      <li key={r.at.toISOString()}>
                        {formatDateTime(r.at, tz)} <span className="text-muted-foreground">· {formatRelative(r.at)}</span>
                        {r.window ? <span className="block text-xs text-muted-foreground">{formatWindow({ start: r.window.start.toISOString(), end: r.window.end.toISOString() }, tz)}</span> : null}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm text-muted-foreground">{W.noNextRuns}</p>
                )}
                <Issues warnings={warnings} title={W.warnings} />
                {attempted.has(REVIEW) && errors.length ? <Issues errors={errors} /> : null}
              </div>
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
            <Button type="button" variant="ghost" onClick={() => router.push(monitorId ? `${projectPath}/monitors/${monitorId}` : projectPath)}>
              {W.cancel}
            </Button>
          </div>
          <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
            <p role="status" aria-live="polite" className="text-sm text-status-fail sm:text-right">
              {errorsHere ? W.fixErrors(errorsHere) : null}
            </p>
            {step < REVIEW ? (
              <Button type="submit">
                {W.continue}
                <ArrowRight aria-hidden />
              </Button>
            ) : (
              <Button type="submit" disabled={submitting}>
                {submitting ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
                {submitting ? W.saving : mode === 'create' ? W.create : W.save}
              </Button>
            )}
          </div>
        </footer>
      </form>
    </div>
  );
}

function notifySaved(message: string, warnings: MonitorIssue[]) {
  if (warnings.length) toast.warning(W.savedWithWarnings, { description: warnings.map((w) => w.message).join(' ') });
  else toast.success(message);
}

function ConnectionPicker({ id, label, value, onChange, connections, error }: { id: string; label: string; value: string; onChange: (v: string) => void; connections: WizardConnection[]; error?: string }) {
  const c = connections.find((x) => x.id === value);
  return (
    <div className="space-y-2">
      <Field label={label} id={id} required error={error}>
        <NativeSelect value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{W.pickConnection}</option>
          {connections.map((x) => (
            <option key={x.id} value={x.id}>
              {`${x.name} (${ENGINE_LABELS[x.engine] ?? x.engine})`}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {c ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <EngineTag engine={c.engine} />
          <span className="truncate font-mono">{c.where}</span>
        </p>
      ) : null}
    </div>
  );
}

function ReviewWhen({ f, peers }: { f: FormState; peers: { id: string; name: string }[] }) {
  const S = t.monitors.settings;
  const name = (id: string) => peers.find((p) => p.id === id)?.name ?? id;
  const win = windowText({ windowMode: f.windowMode, windowConfig: { rollingMinutes: num(f.rollingMinutes), lagMinutes: num(f.lagMinutes) || 0 } });
  return (
    <>
      <p>{`${scheduleText(f.schedule, f.timezone)} · ${f.timezone}`}</p>
      {f.upstream.length ? (
        <p className="text-muted-foreground">{f.upstream.map((u) => `${name(u.monitorId)} (${t.monitors.lineage.conditions[u.condition]})`).join(', ')}</p>
      ) : null}
      <p className="text-muted-foreground">{win ?? t.monitors.noWindow}</p>
      <p className="text-muted-foreground">
        {f.freshnessOn ? `${S.freshness}: ${S.freshnessRetry(minutesText(num(f.retryEvery) || 0), minutesText(num(f.maxWait) || 0))}` : S.noFreshness}
      </p>
      <p className="text-muted-foreground">{`${S.keepMatchedKeys}: ${f.keepMatchedKeys ? S.yes : S.no}`}</p>
    </>
  );
}

function Issues({ warnings = [], errors = [], title }: { warnings?: MonitorIssue[]; errors?: MonitorIssue[]; title?: string }) {
  if (!warnings.length && !errors.length) return null;
  return (
    <div className="space-y-2">
      {title && warnings.length ? <h4 className="text-sm font-semibold">{title}</h4> : null}
      {errors.length ? (
        <ul role="alert" className="space-y-1 rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-3 text-sm">
          {errors.map((e, i) => (
            <li key={i} className="flex gap-2">
              <XCircle className="mt-0.5 size-4 shrink-0 text-status-fail" aria-hidden />
              {e.message}
            </li>
          ))}
        </ul>
      ) : null}
      {warnings.length ? (
        <ul className="space-y-1 rounded-md border border-l-4 border-l-tier-review bg-tier-review-bg p-3 text-sm">
          {warnings.map((w, i) => (
            <li key={i} className="flex gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-tier-review" aria-hidden />
              {w.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function StepIndicator({ step, reached, hasErrors, onSelect }: { step: Step; reached: Step; hasErrors: (s: Step) => boolean; onSelect: (s: Step) => void }) {
  return (
    <nav aria-label={t.monitors.newMonitor}>
      <ol className="grid grid-cols-6 gap-2">
        {W.steps.map((label, i) => {
          const s = i as Step;
          const current = s === step;
          const done = s < step || (s <= reached && !current && !hasErrors(s));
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
              <span className={cn('hidden truncate text-sm lg:inline', current ? 'font-semibold' : 'text-muted-foreground')}>{label}</span>
              <span className="sr-only">
                {`${W.stepOf(i + 1, STEPS)}: ${label}`}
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
