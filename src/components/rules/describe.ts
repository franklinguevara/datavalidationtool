import { t } from '@/i18n/en';
import type { Rule, Transform } from '@/lib/rules/types';

/** Plain-language summaries for the rule list preview (SPEC_MONITORS_AND_RULES §12.2). Pure. */

export function transformText(x: Transform): string {
  if ('pattern' in x) return `replace /${x.pattern}/ with "${x.with}"`;
  if ('arg' in x) return `${x.op} ${typeof x.arg === 'string' ? JSON.stringify(x.arg) : x.arg}`;
  return x.op;
}

export function scopeParts(rule: Rule): { label: string; value: string }[] {
  const s = t.ruleSet.scope;
  const w = rule.when;
  const parts: { label: string; value: string }[] = [];
  if (w.checks?.length) parts.push({ label: s.checks, value: w.checks.join(', ') });
  if (w.columns?.length) parts.push({ label: s.columns, value: w.columns.join(', ') });
  if (w.defect_types?.length) parts.push({ label: s.types, value: w.defect_types.join(', ') });
  if (w.source_matches) parts.push({ label: s.source, value: `/${w.source_matches}/` });
  if (w.target_matches) parts.push({ label: s.target, value: `/${w.target_matches}/` });
  return parts;
}

export function conditionText(rule: Rule): string {
  const c = t.ruleSet.condition;
  if (rule.equalAfter?.length) return c.equalAfter(rule.equalAfter.map(transformText).join(' → '));
  const n = rule.numeric;
  if (n) {
    const within = [n.within_abs ? c.withinAbs(n.within_abs) : null, n.within_pct ? c.withinPct(n.within_pct) : null].filter((x): x is string => Boolean(x));
    const gte = [n.abs_diff_gte ? c.absGte(n.abs_diff_gte) : null, n.pct_diff_gte ? c.pctGte(n.pct_diff_gte) : null].filter((x): x is string => Boolean(x));
    const text = [within.join(n.combine === 'or' ? ' or ' : ' and '), ...gte].filter(Boolean).join(' and ');
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : c.always;
  }
  return c.always;
}

/** Text area offsets of a 1-based line, to select it when a problem is clicked. */
export function lineRange(text: string, line: number): [number, number] {
  let start = 0;
  for (let i = 1; i < line; i++) {
    const nl = text.indexOf('\n', start);
    if (nl === -1) return [text.length, text.length];
    start = nl + 1;
  }
  const end = text.indexOf('\n', start);
  return [start, end === -1 ? text.length : end];
}
