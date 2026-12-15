'use client';

import { AlertTriangle, Lightbulb, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { YamlEditor } from '@/components/rules/YamlEditor';
import { EmptyState } from '@/components/states/EmptyState';
import { TierBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { ApiError, api, detailLines } from '@/lib/client-api';
import { formatDateTime, formatRelative } from '@/lib/format';
import type { RuleTier } from '@/lib/rules/tiers';

const S = t.workspace.suggestions;

export interface SuggestionExample {
  id: string;
  runId: string;
  fromTier: RuleTier;
  toTier: RuleTier;
  reason: string;
  sourceValue: string | null;
  targetValue: string | null;
  author: string;
  createdAt: string;
}

export interface SuggestionTarget {
  ruleSetId: string;
  name: string;
  version: number;
  target: boolean;
  rules: string[];
  position: number;
  before: string | null;
}

export interface SuggestionView {
  id: string;
  status: 'OPEN' | 'SNOOZED' | 'DISMISSED' | 'ACCEPTED';
  checkName: string;
  column: string | null;
  pattern: string;
  patternLabel: string;
  proposedTier: RuleTier;
  proposedYaml: string;
  evidenceCount: number;
  runCount: number;
  examples: SuggestionExample[];
  impactPreview: { differences: number; runs: number; days: number; truncated: boolean };
  tolerance: { measure: 'abs' | 'pct'; value: string; max: string; observed: string[] } | null;
  ruleSets: SuggestionTarget[];
  snoozedUntil: string | null;
  resolvedReason: string | null;
}

export interface SuggestionsData {
  suggestions: SuggestionView[];
  accepted: { id: string; checkName: string; column: string | null; patternLabel: string; proposedTier: RuleTier; ruleSet: string | null; version: number | null; resolvedBy: string | null; resolvedAt: string | null }[];
  conflicts: { checkName: string; column: string | null; patternLabel: string; tiers: { tier: RuleTier; decisions: number; lastAt: string }[]; examples: SuggestionExample[] }[];
  open: number;
}

/**
 * Rule suggestions tab (MR §9.4, §12.2): open suggestions with their evidence, examples and impact; Accept
 * (choose rule set and position, edit the YAML, the whole rule set is validated, a new version is written),
 * Dismiss (muted until the evidence doubles) or Snooze (30 days). Groups where decisions disagree are listed
 * separately. Nothing is applied without a person accepting it.
 */
export function SuggestionsPanel({ data, basePath, timezone, canAccept }: { data: SuggestionsData; basePath: string; timezone: string; canAccept: boolean }) {
  const [accepting, setAccepting] = useState<SuggestionView | null>(null);
  const [dismissing, setDismissing] = useState<SuggestionView | null>(null);
  const open = data.suggestions.filter((s) => s.status === 'OPEN');
  const parked = data.suggestions.filter((s) => s.status !== 'OPEN');
  const nothing = !data.suggestions.length && !data.conflicts.length && !data.accepted.length;

  return (
    <section aria-labelledby="suggestions-heading" className="space-y-6">
      <div>
        <h2 id="suggestions-heading" className="text-lg font-semibold">
          {S.title}
        </h2>
        <p className="text-sm text-muted-foreground">{S.intro}</p>
      </div>
      {nothing ? (
        <EmptyState Icon={Lightbulb} title={S.empty}>
          {S.emptyBody}
        </EmptyState>
      ) : (
        <>
          <section aria-labelledby="open-suggestions" className="space-y-3">
            <h3 id="open-suggestions" className="font-semibold">
              {S.open} <span className="text-sm font-normal text-muted-foreground">({open.length})</span>
            </h3>
            {open.length ? (
              open.map((s) => <SuggestionCard key={s.id} s={s} timezone={timezone} canAccept={canAccept} onAccept={() => setAccepting(s)} onDismiss={() => setDismissing(s)} />)
            ) : (
              <p className="text-sm text-muted-foreground">{S.noOpen}</p>
            )}
          </section>
          {data.conflicts.length ? <Conflicts conflicts={data.conflicts} timezone={timezone} /> : null}
          {parked.length ? (
            <section aria-labelledby="parked-suggestions" className="space-y-2">
              <h3 id="parked-suggestions" className="font-semibold">
                {S.parked}
              </h3>
              <ul className="divide-y rounded-md border bg-surface text-sm">
                {parked.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
                    <span className="font-medium">{S.subject(s.checkName, s.column)}</span>
                    <span className="text-muted-foreground">{s.patternLabel}</span>
                    <TierBadge tier={s.proposedTier} size="sm" />
                    <span className="text-muted-foreground">
                      {s.status === 'SNOOZED' ? S.snoozed(formatDateTime(s.snoozedUntil, timezone)) : S.dismissed(s.resolvedReason)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {data.accepted.length ? (
            <section aria-labelledby="accepted-suggestions" className="space-y-2">
              <h3 id="accepted-suggestions" className="font-semibold">
                {S.recentlyAccepted}
              </h3>
              <ul className="divide-y rounded-md border bg-surface text-sm">
                {data.accepted.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
                    <span className="font-medium">{S.subject(a.checkName, a.column)}</span>
                    <span className="text-muted-foreground">{a.patternLabel}</span>
                    <TierBadge tier={a.proposedTier} size="sm" />
                    <span className="text-muted-foreground">
                      {S.acceptedInto(a.ruleSet, a.version, a.resolvedBy)}
                      {a.resolvedAt ? ` · ${formatRelative(a.resolvedAt)}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
      <AcceptSheet suggestion={accepting} basePath={basePath} onClose={() => setAccepting(null)} />
      <DismissDialog suggestion={dismissing} onClose={() => setDismissing(null)} />
    </section>
  );
}

function SuggestionCard({ s, timezone, canAccept, onAccept, onDismiss }: { s: SuggestionView; timezone: string; canAccept: boolean; onAccept: () => void; onDismiss: () => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const headingId = useId();
  const unit = s.tolerance?.measure === 'pct' ? '%' : '';

  async function snooze() {
    setBusy(true);
    try {
      await api(`/api/suggestions/${s.id}/snooze`, { body: { days: 30 } });
      toast.success(S.snoozedDone);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article aria-labelledby={headingId} className="space-y-3 rounded-md border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h4 id={headingId} className="font-medium">
            {S.subject(s.checkName, s.column)}
          </h4>
          <p className="text-sm">{s.patternLabel}</p>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">{S.proposes}</span>
          <TierBadge tier={s.proposedTier} />
        </div>
      </div>
      <ul className="space-y-1 text-sm">
        <li>{S.evidence(s.evidenceCount, s.runCount)}</li>
        <li>
          {S.impact(s.impactPreview.differences, s.impactPreview.runs, s.impactPreview.days)}
          {s.impactPreview.truncated ? <span className="text-muted-foreground"> {S.impactTruncated}</span> : null}
        </li>
        {s.tolerance ? (
          <li>
            {S.tolerance(s.tolerance.value, s.tolerance.max, unit)}{' '}
            <span className="text-muted-foreground">
              {S.observed}: {s.tolerance.observed.slice(-20).join(', ')}
              {s.tolerance.observed.length > 20 ? ' …' : ''}
            </span>
          </li>
        ) : null}
      </ul>
      <Examples examples={s.examples} timezone={timezone} />
      <div className="flex flex-wrap gap-2">
        {canAccept ? <Button onClick={onAccept}>{S.accept}</Button> : null}
        <Button variant="outline" onClick={onDismiss}>
          {S.dismiss}
        </Button>
        <Button variant="outline" disabled={busy} onClick={snooze}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {S.snooze}
        </Button>
      </div>
      {!canAccept ? <p className="text-xs text-muted-foreground">{S.noPermission}</p> : null}
    </article>
  );
}

const shown = (v: string | null) => (v === null ? S.nullValue : v === '' ? S.emptyValue : v);

function Examples({ examples, timezone }: { examples: SuggestionExample[]; timezone: string }) {
  if (!examples.length) return null;
  return (
    <Collapsible>
      <CollapsibleTrigger className="text-sm font-medium text-brand hover:underline">{S.examples(examples.length)}</CollapsibleTrigger>
      <CollapsibleContent className="mt-2 overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{S.colValues}</TableHead>
              <TableHead>{S.colDecision}</TableHead>
              <TableHead>{S.colReason}</TableHead>
              <TableHead>{S.colBy}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {examples.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="max-w-64 font-mono text-xs break-all">
                  {e.sourceValue === null && e.targetValue === null ? '—' : `${shown(e.sourceValue)} → ${shown(e.targetValue)}`}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="inline-flex items-center gap-1">
                    <TierBadge tier={e.fromTier} size="sm" />
                    <span aria-hidden>→</span>
                    <span className="sr-only">to</span>
                    <TierBadge tier={e.toTier} size="sm" />
                  </span>
                </TableCell>
                <TableCell className="max-w-80 text-sm">{e.reason}</TableCell>
                <TableCell className="text-sm whitespace-nowrap">
                  {e.author}
                  <span className="block text-xs text-muted-foreground">{formatDateTime(e.createdAt, timezone)}</span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CollapsibleContent>
    </Collapsible>
  );
}

function Conflicts({ conflicts, timezone }: { conflicts: SuggestionsData['conflicts']; timezone: string }) {
  return (
    <section aria-labelledby="decision-conflicts" className="space-y-3">
      <div>
        <h3 id="decision-conflicts" className="flex items-center gap-2 font-semibold">
          <AlertTriangle className="size-4 text-warning" aria-hidden />
          {S.conflicts}
        </h3>
        <p className="text-sm text-muted-foreground">{S.conflictsIntro}</p>
      </div>
      {conflicts.map((c) => (
        <article key={`${c.checkName}|${c.column}|${c.patternLabel}`} className="space-y-2 rounded-md border bg-surface p-4">
          <h4 className="font-medium">{S.subject(c.checkName, c.column)}</h4>
          <p className="text-sm">{c.patternLabel}</p>
          <ul className="flex flex-wrap gap-3 text-sm">
            {c.tiers.map((x) => (
              <li key={x.tier} className="flex items-center gap-1.5">
                <TierBadge tier={x.tier} size="sm" /> {S.tierCount(x.decisions)}
              </li>
            ))}
          </ul>
          <Examples examples={c.examples} timezone={timezone} />
        </article>
      ))}
    </section>
  );
}

function AcceptSheet({ suggestion, basePath, onClose }: { suggestion: SuggestionView | null; basePath: string; onClose: () => void }) {
  return (
    <Sheet open={suggestion !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
        {suggestion ? <AcceptForm key={suggestion.id} s={suggestion} basePath={basePath} onClose={onClose} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function AcceptForm({ s, basePath, onClose }: { s: SuggestionView; basePath: string; onClose: () => void }) {
  const router = useRouter();
  const id = useId();
  const [ruleSetId, setRuleSetId] = useState(s.ruleSets[0]?.ruleSetId ?? '');
  const target = s.ruleSets.find((r) => r.ruleSetId === ruleSetId) ?? null;
  const [position, setPosition] = useState(target?.position ?? 0);
  const [yaml, setYaml] = useState(s.proposedYaml);
  const [changeNote, setChangeNote] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  function chooseRuleSet(next: string) {
    setRuleSetId(next);
    setPosition(s.ruleSets.find((r) => r.ruleSetId === next)?.position ?? 0);
  }

  async function accept() {
    if (!target) return;
    setBusy(true);
    setProblems([]);
    try {
      const r = await api<{ version: number }>(`/api/suggestions/${s.id}/accept`, {
        body: { ruleSetId, position, ...(yaml !== s.proposedYaml ? { yaml } : {}), ...(changeNote.trim() ? { changeNote: changeNote.trim() } : {}) },
      });
      toast.success(S.accepted(target.name, r.version), { description: S.reclassifyHint });
      onClose();
      router.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        const d = e.details as { errors?: { message: string; ruleName?: string }[] } | unknown[] | undefined;
        const lines = Array.isArray(d) ? detailLines(d) : (d?.errors ?? []).map((x) => (x.ruleName ? `${x.ruleName}: ${x.message}` : x.message));
        setProblems(lines.length ? lines : [e.message]);
      } else {
        toast.error(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SheetHeader>
        <SheetTitle>{S.acceptTitle}</SheetTitle>
        <SheetDescription>{S.acceptBody}</SheetDescription>
      </SheetHeader>
      <div className="space-y-4 px-4">
        <p className="text-sm">
          <span className="font-medium">{S.subject(s.checkName, s.column)}</span> · {s.patternLabel}
        </p>
        {s.ruleSets.length === 0 ? (
          <p className="rounded-md border p-3 text-sm">
            {S.noRuleSet}{' '}
            <Link href={`${basePath}?tab=rule-sets`} className="font-medium text-brand hover:underline">
              {t.workspace.tabs.ruleSets}
            </Link>
          </p>
        ) : (
          <>
            <Field label={S.ruleSet} id={`${id}-rs`} required>
              <NativeSelect value={ruleSetId} onChange={(e) => chooseRuleSet(e.target.value)}>
                {s.ruleSets.map((r) => (
                  <option key={r.ruleSetId} value={r.ruleSetId}>
                    {r.name} (v{r.version}){r.target ? ` — ${S.targetNote}` : ''}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {target ? (
              <Field label={S.position} id={`${id}-pos`} hint={S.positionHint}>
                <NativeSelect value={position} onChange={(e) => setPosition(Number(e.target.value))}>
                  {[...target.rules.map((name, i) => ({ i, label: i === 0 ? `${S.atStart} — ${S.before(name)}` : S.before(name) })), { i: target.rules.length, label: S.atEnd }].map((o) => (
                    <option key={o.i} value={o.i}>
                      {o.label}
                      {o.i === target.position ? ` ${S.proposed}` : ''}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
            ) : null}
            <div className="space-y-1.5">
              <p id={`${id}-yaml-label`} className="text-sm font-medium">
                {S.rule}
              </p>
              <p id={`${id}-yaml-hint`} className="text-xs text-muted-foreground">
                {S.ruleHint}
              </p>
              <YamlEditor id={`${id}-yaml`} value={yaml} onChange={setYaml} issues={[]} ariaLabel={S.rule} ariaDescribedBy={`${id}-yaml-hint`} />
            </div>
            <Field label={S.changeNote} id={`${id}-note`} hint={S.changeNoteHint}>
              <Input value={changeNote} maxLength={500} onChange={(e) => setChangeNote(e.target.value)} />
            </Field>
            {problems.length ? (
              <div role="alert" className="rounded-md border border-destructive p-3 text-sm">
                <p className="font-medium">{S.problems}</p>
                <ul className="mt-1 list-disc pl-5">
                  {problems.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </div>
      <SheetFooter>
        <Button variant="outline" onClick={onClose}>
          {t.common.cancel}
        </Button>
        <Button disabled={busy || !target || !yaml.trim()} onClick={accept}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {S.acceptConfirm}
        </Button>
      </SheetFooter>
    </>
  );
}

function DismissDialog({ suggestion, onClose }: { suggestion: SuggestionView | null; onClose: () => void }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();

  async function dismiss() {
    if (!suggestion) return;
    setBusy(true);
    try {
      await api(`/api/suggestions/${suggestion.id}/dismiss`, { body: { reason: reason.trim() } });
      toast.success(S.dismissedDone);
      setReason('');
      onClose();
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={suggestion !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{S.dismissTitle}</DialogTitle>
          <DialogDescription>{S.dismissBody}</DialogDescription>
        </DialogHeader>
        <Field label={S.reason} id={`${id}-reason`} hint={S.reasonHint} required>
          <Textarea value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button disabled={busy || reason.trim().length < 10} onClick={dismiss}>
            {S.dismiss.replace('…', '')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
