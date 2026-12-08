/**
 * Display helpers for the run report's side-by-side diff (DESIGN_SPEC §6.4). Pure, no I/O.
 * Numbers are compared as decimals (decimal.js), never as JS floats (CLAUDE.md).
 */
import Decimal from 'decimal.js';

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

const scaleOf = (s: string) => {
  const m = /\.(\d+)/.exec(s.replace(/[eE].*$/, ''));
  return m ? m[1].length : 0;
};

function group(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** "+0.50" / "+0.4%" for two numeric values; null when either is not a number or they are equal. */
export function numericDelta(source: string | null, target: string | null): { delta: string; percent: string | null } | null {
  if (source === null || target === null) return null;
  const a = source.trim();
  const b = target.trim();
  if (!NUMBER.test(a) || !NUMBER.test(b)) return null;
  const da = new Decimal(a);
  const db = new Decimal(b);
  const diff = db.minus(da);
  if (diff.isZero()) return null;
  const scale = Math.max(scaleOf(a), scaleOf(b));
  const sign = diff.isNegative() ? '-' : '+';
  const [i, f] = diff.abs().toFixed(scale).split('.');
  const delta = `${sign}${group(i)}${f ? `.${f}` : ''}`;
  const percent = da.isZero() ? null : `${sign}${diff.abs().div(da.abs()).times(100).toFixed(1)}%`;
  return { delta, percent };
}

/** Common prefix, the differing middles, and common suffix (by code point) for highlighting. */
export function charDiff(source: string, target: string): { prefix: string; source: string; target: string; suffix: string } {
  const a = Array.from(source);
  const b = Array.from(target);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return {
    prefix: a.slice(0, p).join(''),
    source: a.slice(p, a.length - s).join(''),
    target: b.slice(p, b.length - s).join(''),
    suffix: a.slice(a.length - s).join(''),
  };
}
