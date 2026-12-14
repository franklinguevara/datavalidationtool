/**
 * Numeric conditions (SPEC_MONITORS_AND_RULES §6.4). decimal.js on the normalized string values, never floats.
 * Non-numeric (or null) values make the condition false.
 */
import { Decimal } from '../compare/normalize';
import type { NumericCondition } from './types';

const NUMERIC = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

function toDecimal(v: string | null): Decimal | null {
  if (v === null) return null;
  const s = v.trim();
  return NUMERIC.test(s) ? new Decimal(s) : null;
}

/** p% of |s|. */
function pctOf(s: Decimal, p: string): Decimal {
  return s.abs().times(new Decimal(p)).dividedBy(100);
}

/**
 * All given tests must hold, except that two `within_*` tests combine with OR when `combine` is 'or'
 * (an `or_within_*` key was used). `within_pct` / `pct_diff_gte` are relative to the source value; when the
 * source is 0, `within_pct` holds only if the target is 0 too and `pct_diff_gte` holds whenever the target isn't 0.
 */
export function numericHolds(c: NumericCondition, source: string | null, target: string | null): boolean {
  const s = toDecimal(source);
  const t = toDecimal(target);
  if (!s || !t) return false;
  const diff = s.minus(t).abs();

  const within: boolean[] = [];
  if (c.within_abs !== undefined) within.push(diff.lte(new Decimal(c.within_abs)));
  if (c.within_pct !== undefined) within.push(s.isZero() ? t.isZero() : diff.lte(pctOf(s, c.within_pct)));
  if (within.length > 0) {
    const ok = c.combine === 'or' ? within.some(Boolean) : within.every(Boolean);
    if (!ok) return false;
  }

  if (c.abs_diff_gte !== undefined && !diff.gte(new Decimal(c.abs_diff_gte))) return false;
  if (c.pct_diff_gte !== undefined) {
    const ok = s.isZero() ? !t.isZero() : diff.gte(pctOf(s, c.pct_diff_gte));
    if (!ok) return false;
  }

  return (
    within.length > 0 || c.abs_diff_gte !== undefined || c.pct_diff_gte !== undefined
  );
}
