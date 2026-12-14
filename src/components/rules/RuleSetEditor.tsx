'use client';

import { AlertTriangle, CheckCircle2, ListChecks, XCircle } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { EmptyState } from '@/components/states/EmptyState';
import { ErrorState } from '@/components/states/ErrorState';
import { TierBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/i18n/en';
import { ApiError, api, detailLines } from '@/lib/client-api';
import { formatDateTime, formatRelative } from '@/lib/format';
import { parseRuleSet, type ParseResult, type RuleIssue, type RuleSet } from '@/lib/rules';
import { conditionText, lineRange, scopeParts } from './describe';
import { EXAMPLE_RULE_SET, STARTER_RULE_SET } from './example';

interface Saved {
  yaml: string | null;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
}

const R = t.ruleSet;

/** Line-break opportunities after underscores, wildcards and dots only, so names never split mid-word. */
function softBreaks(text: string): React.ReactNode {
  const parts = text.split(/(?<=[_*.])/);
  return parts.map((x, i) => (
    <span key={i}>
      {x}
      {i < parts.length - 1 ? <wbr /> : null}
    </span>
  ));
}

/**
 * Project rule set editor (SPEC_MONITORS_AND_RULES §6, §12.2). Loads through
 * GET /api/projects/:id/rule-set (ruleSet:read), saves with PUT (project:update). Validation runs in
 * the browser as you type with the same parser the server uses; the server's answer wins on save.
 */
export function RuleSetEditor({ projectId, canEdit, timezone }: { projectId: string; canEdit: boolean; timezone: string }) {
  const url = `/api/projects/${projectId}/rule-set`;
  const [saved, setSaved] = useState<Saved | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState<string | null>(null); // null = not editing a new set yet
  const [serverIssues, setServerIssues] = useState<{ errors: RuleIssue[]; warnings: RuleIssue[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const ac = new AbortController();
    api<Saved>(url, { signal: ac.signal })
      .then((s) => {
        setSaved(s);
        setDraft(s.yaml);
      })
      .catch((e) => {
        if (!ac.signal.aborted) setLoadError(Boolean(e));
      });
    return () => ac.abort();
  }, [url]);

  const text = draft ?? '';
  const deferred = useDeferredValue(text);
  const parsed: ParseResult | null = useMemo(() => (deferred.trim() ? parseRuleSet(deferred) : null), [deferred]);
  const dirty = saved !== null && (draft ?? '') !== (saved.yaml ?? '');

  if (loadError) return <ErrorState title={R.loadError} />;
  if (!saved) {
    return (
      <p role="status" className="rounded-md border bg-surface px-4 py-8 text-center text-sm text-muted-foreground">
        {R.loading}
      </p>
    );
  }

  const save = async (yaml: string) => {
    setBusy(true);
    setServerIssues(null);
    try {
      const res = await api<Saved & { warnings?: RuleIssue[] }>(url, { method: 'PUT', body: { yaml } });
      setSaved({ yaml: res.yaml, updatedAt: res.updatedAt, updatedBy: res.updatedBy });
      setDraft(res.yaml);
      toast.success(R.saved);
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        // Rule problems come as { errors, warnings }; request-shape problems (e.g. too large) as a list.
        const d = (Array.isArray(e.details) ? { errors: detailLines(e.details).map((message) => ({ severity: 'error' as const, message })) } : (e.details ?? {})) as {
          errors?: RuleIssue[];
          warnings?: RuleIssue[];
        };
        setServerIssues({ errors: d.errors?.length ? d.errors : [{ severity: 'error', message: e.message }], warnings: d.warnings ?? [] });
        toast.error(R.saveError);
      } else {
        toast.error(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusy(false);
      setConfirmRemove(false);
    }
  };

  const goToLine = (line: number) => {
    const el = area.current;
    if (!el) return;
    const [a, b] = lineRange(el.value, line);
    el.focus();
    el.setSelectionRange(a, b);
    // Scroll the line into view: line height × (line - a few lines of context).
    const lh = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.scrollTop = Math.max(0, (line - 4) * lh);
  };

  const lastSaved =
    saved.updatedAt && saved.updatedBy ? (
      <span title={formatDateTime(saved.updatedAt, timezone)}>{R.lastSaved(saved.updatedBy.name, formatRelative(saved.updatedAt))}</span>
    ) : saved.yaml ? null : (
      R.neverSaved
    );

  // Nothing saved and not started: offer the example.
  if (!saved.yaml && !draft) {
    return (
      <EmptyState
        title={R.emptyTitle}
        Icon={ListChecks}
        action={canEdit ? <Button onClick={() => setDraft(EXAMPLE_RULE_SET)}>{R.startExample}</Button> : undefined}
        secondary={
          canEdit ? (
            <Button variant="outline" onClick={() => setDraft(STARTER_RULE_SET)}>
              {R.writeOwn}
            </Button>
          ) : undefined
        }
      >
        {R.emptyBody}
      </EmptyState>
    );
  }

  const errors = serverIssues?.errors.length ? serverIssues.errors : parsed && !parsed.ok ? parsed.errors : [];
  const warnings = serverIssues?.warnings.length ? serverIssues.warnings : (parsed?.warnings ?? []);
  const ruleSet: RuleSet | null = parsed?.ok ? parsed.ruleSet : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl space-y-1">
          <h2 className="text-lg font-semibold">{R.heading}</h2>
          <p className="text-sm text-muted-foreground">{R.intro}</p>
          {!canEdit ? <p className="text-sm text-muted-foreground">{R.readOnly}</p> : null}
        </div>
        <p className="text-sm text-muted-foreground">{lastSaved}</p>
      </div>

      {/* Stacked: the rule list gets the full width so scopes read whole at 1280 px. */}
      <div className="space-y-6">
        <div className="min-w-0 space-y-3">
          <label htmlFor="rule-set-yaml" className="block text-sm font-medium">
            {R.editorLabel}
            {dirty ? <span className="ml-2 rounded-sm bg-tier-review-bg px-1.5 py-0.5 text-xs font-medium text-tier-review">{R.unsaved}</span> : null}
          </label>
          {canEdit ? <p className="text-xs text-muted-foreground">{R.editorHint}</p> : null}
          <textarea
            id="rule-set-yaml"
            ref={area}
            value={text}
            readOnly={!canEdit}
            onChange={(e) => {
              setDraft(e.target.value);
              setServerIssues(null);
            }}
            onKeyDown={(e) => {
              // Tab inserts two spaces (YAML indentation) instead of leaving the field; Esc then Tab still leaves.
              if (e.key === 'Tab' && !e.shiftKey && canEdit && !e.nativeEvent.isComposing) {
                const el = e.currentTarget;
                if (el.dataset.escaped === '1') return;
                e.preventDefault();
                const { selectionStart: a, selectionEnd: b } = el;
                const next = `${el.value.slice(0, a)}  ${el.value.slice(b)}`;
                setDraft(next);
                requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
              }
              e.currentTarget.dataset.escaped = e.key === 'Escape' ? '1' : '0';
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-invalid={errors.length > 0 || undefined}
            aria-describedby="rule-set-issues"
            rows={26}
            className={cn(
              'block w-full resize-y rounded-sm border border-border-input bg-surface px-3 py-2 font-mono text-[13px] leading-5 whitespace-pre text-foreground',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
              !canEdit && 'bg-surface-sunken',
              errors.length > 0 && 'border-status-fail',
            )}
          />

          <div id="rule-set-issues" aria-live="polite" className="space-y-2">
            <IssueBlock kind="error" issues={errors} onLine={goToLine} />
            <IssueBlock kind="warning" issues={warnings} onLine={goToLine} />
            {text.trim() && errors.length === 0 && ruleSet ? (
              <p className="flex items-center gap-2 text-sm text-status-pass">
                <CheckCircle2 className="size-4" aria-hidden />
                {R.valid(ruleSet.rules.length)}
              </p>
            ) : null}
          </div>

          {canEdit ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {saved.yaml ? (
                <Button variant="ghost" className="mr-auto text-status-fail" disabled={busy} onClick={() => setConfirmRemove(true)}>
                  {R.remove}
                </Button>
              ) : null}
              {dirty ? (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setDraft(saved.yaml);
                    setServerIssues(null);
                  }}
                >
                  {R.discard}
                </Button>
              ) : null}
              <Button disabled={busy || !dirty || errors.length > 0 || !text.trim()} onClick={() => save(text)}>
                {busy ? R.saving : R.save}
              </Button>
            </div>
          ) : null}
        </div>

        <RulePreview ruleSet={ruleSet} />
      </div>

      <Dialog open={confirmRemove} onOpenChange={(o) => !o && setConfirmRemove(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{R.remove}</DialogTitle>
            <DialogDescription>{R.removeConfirm}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRemove(false)}>
              {t.common.cancel}
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => save('')}>
              {R.remove}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function IssueBlock({ kind, issues, onLine }: { kind: 'error' | 'warning'; issues: RuleIssue[]; onLine: (line: number) => void }) {
  if (!issues.length) return null;
  const Icon = kind === 'error' ? XCircle : AlertTriangle;
  return (
    <div className={cn('rounded-md border px-3 py-2 text-sm', kind === 'error' ? 'border-status-fail/40 bg-status-fail-bg' : 'border-tier-review/40 bg-tier-review-bg')}>
      <p className={cn('flex items-center gap-2 font-semibold', kind === 'error' ? 'text-status-fail' : 'text-tier-review')}>
        <Icon className="size-4" aria-hidden />
        {kind === 'error' ? R.errorsTitle(issues.length) : R.warningsTitle(issues.length)}
      </p>
      <ul className="mt-1 space-y-1">
        {issues.map((i, n) => (
          <li key={n} className="flex gap-2 text-foreground">
            {i.line ? (
              <button type="button" onClick={() => onLine(i.line!)} className="shrink-0 font-mono text-xs font-medium text-brand underline-offset-2 hover:underline">
                {R.line(i.line)}
              </button>
            ) : null}
            <span>
              {i.ruleName ? <span className="font-medium">{i.ruleName}: </span> : null}
              {i.message}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Rule list preview (§12.2): order, name, scope, condition, tier. Shows the last valid parse. */
export function RulePreview({ ruleSet }: { ruleSet: RuleSet | null }) {
  const [last, setLast] = useState<RuleSet | null>(ruleSet);
  if (ruleSet && ruleSet !== last) setLast(ruleSet);
  const rs = ruleSet ?? last;
  const c = R.col;
  return (
    <section aria-labelledby="rule-preview-heading" className={cn('min-w-0 space-y-2', !ruleSet && rs && 'opacity-60')}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="rule-preview-heading" className="text-sm font-medium">
          {R.previewHeading}
        </h3>
        {rs ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {R.unmatched}
            <TierBadge tier={rs.unmatchedTier} size="sm" />
          </p>
        ) : null}
      </div>
      {!rs || rs.rules.length === 0 ? (
        <p className="rounded-md border border-dashed bg-surface px-4 py-6 text-center text-sm text-muted-foreground">{R.previewEmpty}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <table className="w-full text-sm">
            <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="w-8 px-3 py-2 text-right font-semibold">{c.order}</th>
                <th scope="col" className="px-3 py-2 font-semibold">{c.name}</th>
                <th scope="col" className="px-3 py-2 font-semibold">{c.scope}</th>
                <th scope="col" className="px-3 py-2 font-semibold">{c.condition}</th>
                <th scope="col" className="px-3 py-2 font-semibold">{c.tier}</th>
              </tr>
            </thead>
            <tbody>
              {rs.rules.map((r, i) => {
                const parts = scopeParts(r);
                return (
                  <tr key={`${i}-${r.name}`} className={cn('border-t align-top', !r.enabled && 'text-muted-foreground')}>
                    <td className="px-3 py-2 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</td>
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      {r.name}
                      {!r.enabled ? <span className="ml-2 rounded-sm bg-surface-sunken px-1.5 py-0.5 text-xs font-normal">{R.disabled}</span> : null}
                      {r.note ? <span className="block text-xs font-normal text-muted-foreground">{r.note}</span> : null}
                    </th>
                    <td className="px-3 py-2 text-xs">
                      {parts.length ? (
                        <ul className="space-y-0.5">
                          {parts.map((p) => (
                            <li key={p.label}>
                              <span className="text-muted-foreground">{p.label}:</span> <span className="font-mono break-words">{softBreaks(p.value)}</span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-muted-foreground">{R.anyCheck}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs">{conditionText(r)}</td>
                    <td className="px-3 py-2">
                      <TierBadge tier={r.tier} size="sm" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
