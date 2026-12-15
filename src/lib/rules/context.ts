/**
 * §6.6 context warnings (D-124): rules naming checks or columns that no query set used by the rule set's
 * monitors has. Pure. Checks come from the query sets; columns from the latest results of those monitors
 * (SQL text is not parsed for column names), so a column is only flagged when every known check's result
 * columns are known and none matches. No monitors or no known columns → no warning of that kind.
 */
import { wildcardMatch } from './scope';
import type { RuleIssue, RuleSet } from './types';

export interface RuleSetContext {
  /** Check names in the query sets of the monitors using this rule set. */
  checks: readonly string[];
  /** Result column names seen for those checks (source and target), or null when unknown. */
  columns: readonly string[] | null;
}

const quote = (s: string) => `"${s}"`;

export function ruleSetContextWarnings(rs: RuleSet, ctx: RuleSetContext): RuleIssue[] {
  const out: RuleIssue[] = [];
  if (ctx.checks.length === 0) return out;
  for (const r of rs.rules) {
    for (const p of r.when.checks ?? []) {
      if (!ctx.checks.some((c) => wildcardMatch(p, c, false))) {
        out.push({ severity: 'warning', message: `Rule ${quote(r.name)} names the check ${quote(p)}, which no query set used by this rule set's monitors has.`, line: r.line, ruleName: r.name });
      }
    }
    if (!ctx.columns || ctx.columns.length === 0) continue;
    for (const p of r.when.columns ?? []) {
      if (!ctx.columns.some((c) => wildcardMatch(p, c, true))) {
        out.push({ severity: 'warning', message: `Rule ${quote(r.name)} names the column ${quote(p)}, which no recent result of this rule set's monitors has.`, line: r.line, ruleName: r.name });
      }
    }
  }
  return out;
}
