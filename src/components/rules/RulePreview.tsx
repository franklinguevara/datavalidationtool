'use client';

import { AlertTriangle, XCircle } from 'lucide-react';
import { useState } from 'react';
import { cn } from 'cn';
import { TierBadge } from '@/components/status';
import { t } from '@/i18n/en';
import type { RuleIssue, RuleSet } from '@/lib/rules';
import { conditionText, scopeParts } from './describe';

/**
 * Rule set problems and the rule list preview (MR §6.6, §12.2), shared by the rule set editor page.
 */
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
