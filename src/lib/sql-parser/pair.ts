import Decimal from 'decimal.js';
import type { DirectiveName, PairIssue, PairResult, ParseResult, ParsedCheck } from './types';

const sameList = (a: string[], b: string[]) => {
  const norm = (l: string[]) =>
    l
      .map((s) => s.toLowerCase())
      .sort()
      .join('\u0000');
  return norm(a) === norm(b);
};

const CONFLICT_CHECKS: { directive: DirectiveName; equal: (s: ParsedCheck, t: ParsedCheck) => boolean }[] = [
  { directive: 'key', equal: (s, t) => sameList(s.keyColumns, t.keyColumns) },
  { directive: 'ignore', equal: (s, t) => sameList(s.ignoreColumns, t.ignoreColumns) },
  { directive: 'tolerance', equal: (s, t) => new Decimal(s.tolerance).eq(t.tolerance) },
  { directive: 'case_insensitive', equal: (s, t) => s.caseInsensitive === t.caseInsensitive },
  { directive: 'trim', equal: (s, t) => s.trim === t.trim },
  { directive: 'disabled', equal: (s, t) => s.disabled === t.disabled },
];

/**
 * Pairs source and target checks by name (SPEC §5.3). The source file is authoritative for comparison
 * options. When the target file is empty or absent, the source SQL is reused for both sides.
 */
export function pairChecks(source: ParseResult, target: ParseResult | null): PairResult {
  const errors: PairIssue[] = [];
  const warnings: PairIssue[] = [];

  if (target === null || target.empty) {
    return {
      checks: source.checks.map((s, i) => ({ ...toPaired(s, s.sql, s.description, s.windowTz), sortOrder: i })),
      errors,
      warnings,
      reusedSourceForTarget: true,
    };
  }

  const targetByName = new Map(target.checks.map((t) => [t.name, t]));
  const sourceNames = new Set(source.checks.map((s) => s.name));
  const checks: PairResult['checks'] = [];

  for (const s of source.checks) {
    const t = targetByName.get(s.name);
    if (!t) {
      errors.push({
        side: 'SOURCE',
        check: s.name,
        line: s.lineStart,
        message: `Check "${s.name}" is missing in the target file`,
      });
      continue;
    }
    for (const c of CONFLICT_CHECKS) {
      if (t.setDirectives.includes(c.directive) && !c.equal(s, t)) {
        warnings.push({
          side: 'TARGET',
          check: s.name,
          line: t.lineStart,
          message: `Check "${s.name}": @${c.directive} differs between files; the source value wins`,
        });
      }
    }
    checks.push({ ...toPaired(s, t.sql, s.description ?? t.description, t.windowTz), sortOrder: checks.length });
  }

  for (const t of target.checks) {
    if (!sourceNames.has(t.name)) {
      errors.push({
        side: 'TARGET',
        check: t.name,
        line: t.lineStart,
        message: `Check "${t.name}" is missing in the source file`,
      });
    }
  }

  return { checks, errors, warnings, reusedSourceForTarget: false };
}

function toPaired(s: ParsedCheck, targetSql: string, description: string | null, targetWindowTz: string | null) {
  return {
    name: s.name,
    description,
    sourceSql: s.sql,
    targetSql,
    keyColumns: s.keyColumns,
    ignoreColumns: s.ignoreColumns,
    tolerance: s.tolerance,
    caseInsensitive: s.caseInsensitive,
    trim: s.trim,
    disabled: s.disabled,
    sourceWindowTz: s.windowTz,
    targetWindowTz,
  };
}
