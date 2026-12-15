/**
 * `when` scope matching (SPEC_MONITORS_AND_RULES §6.2–6.3). `checks` patterns are case-sensitive, `columns`
 * patterns case-insensitive; `*` matches any run of characters (including none).
 */
import type { ClassifiableDefect, RuleScope } from './types';

export const VALUE_MISMATCH = 'VALUE_MISMATCH';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function wildcardToRegex(pattern: string, caseInsensitive: boolean): RegExp {
  const body = pattern.split('*').map(escapeRegex).join('.*');
  return new RegExp(`^${body}$`, caseInsensitive ? 'is' : 's');
}

export function wildcardMatch(pattern: string, value: string, caseInsensitive: boolean): boolean {
  return wildcardToRegex(pattern, caseInsensitive).test(value);
}

/** A scope with its patterns compiled once, so classifying many defects stays cheap. */
export interface CompiledScope {
  checks: RegExp[] | null;
  columns: RegExp[] | null;
  defectTypes: Set<string> | null;
  source: RegExp | null;
  target: RegExp | null;
  keys: Set<string> | null;
}

/** Key-order-independent text of a row key (D-116). */
export function keyText(key: Record<string, string | null>): string {
  return JSON.stringify(Object.keys(key).sort().map((k) => [k, key[k]]));
}

export function compileScope(when: RuleScope): CompiledScope {
  return {
    checks: when.checks ? when.checks.map((p) => wildcardToRegex(p, false)) : null,
    columns: when.columns ? when.columns.map((p) => wildcardToRegex(p, true)) : null,
    defectTypes: when.defect_types ? new Set(when.defect_types.map((t) => t.toUpperCase())) : null,
    source: when.source_matches !== undefined ? new RegExp(when.source_matches) : null,
    target: when.target_matches !== undefined ? new RegExp(when.target_matches) : null,
    keys: when.keys ? new Set(when.keys.map(keyText)) : null,
  };
}

/**
 * All given keys must match. Non-value differences (anything but VALUE_MISMATCH) only match a scope that
 * names their type in `defect_types` or has no `columns`; when the type is named, `columns` is checked only
 * if the difference has a column (SCHEMA_MISMATCH), since missing rows and count mismatches have none.
 * For missing rows, `columns` with `source_matches`/`target_matches` tests the row's values (D-142).
 */
export function scopeMatches(s: CompiledScope, checkName: string, d: ClassifiableDefect): boolean {
  if (s.checks && !s.checks.some((r) => r.test(checkName))) return false;
  const type = d.type.toUpperCase();
  if (s.defectTypes && !s.defectTypes.has(type)) return false;
  if (s.columns) {
    const isValue = type === VALUE_MISMATCH;
    if (!isValue && !s.defectTypes) return false;
    if (d.column !== null) {
      if (!s.columns.some((r) => r.test(d.column!))) return false;
    } else if (isValue) {
      return false;
    }
  }
  if ((s.source || s.target) && (type === 'MISSING_IN_TARGET' || type === 'MISSING_IN_SOURCE')) {
    // D-142: a missing row has no pair of values; with `columns`, the regex for the side that has the row tests
    // that row's values in the named columns (any may match). The other side's regex never matches.
    const own = type === 'MISSING_IN_TARGET' ? s.source : s.target;
    const other = type === 'MISSING_IN_TARGET' ? s.target : s.source;
    if (other || !own || !s.columns || !d.row) return false;
    const values = Object.entries(d.row).filter(([c]) => s.columns!.some((r) => r.test(c)));
    if (!values.some(([, v]) => v !== null && own.test(v))) return false;
  } else {
    if (s.source && (d.sourceValue === null || !s.source.test(d.sourceValue))) return false;
    if (s.target && (d.targetValue === null || !s.target.test(d.targetValue))) return false;
  }
  if (s.keys && (!d.key || !s.keys.has(keyText(d.key)))) return false;
  return true;
}

function listCovers(wide: string[] | undefined, narrow: string[] | undefined, caseInsensitive: boolean): boolean {
  if (!wide) return true;
  if (!narrow) return false;
  return narrow.every((n) => wide.some((w) => wildcardMatch(w, n, caseInsensitive)));
}

/**
 * True when every difference `narrow` can match is also matched by `wide` (conservative: false when unsure).
 * Used for the "shadowed rule" warning.
 */
export function scopeCovers(wide: RuleScope, narrow: RuleScope): boolean {
  if (!listCovers(wide.checks, narrow.checks, false)) return false;
  if (!listCovers(wide.columns, narrow.columns, true)) return false;
  if (wide.defect_types) {
    if (!narrow.defect_types) return false;
    const w = new Set(wide.defect_types);
    if (!narrow.defect_types.every((t) => w.has(t))) return false;
  }
  // A column-scoped rule with no defect_types only sees value mismatches; a narrower rule naming
  // non-value types is not covered by it.
  if (wide.columns && !wide.defect_types && narrow.defect_types?.some((t) => t !== VALUE_MISMATCH)) return false;
  if (wide.source_matches !== undefined && wide.source_matches !== narrow.source_matches) return false;
  if (wide.target_matches !== undefined && wide.target_matches !== narrow.target_matches) return false;
  if (wide.keys) {
    if (!narrow.keys) return false;
    const w = new Set(wide.keys.map(keyText));
    if (!narrow.keys.every((k) => w.has(keyText(k)))) return false;
  }
  return true;
}

/** Some column named by both scopes (either pattern matches the other). */
export function columnsOverlap(a: string[] | undefined, b: string[] | undefined): boolean {
  if (!a || !b) return false;
  return a.some((x) => b.some((y) => wildcardMatch(x, y, true) || wildcardMatch(y, x, true)));
}
