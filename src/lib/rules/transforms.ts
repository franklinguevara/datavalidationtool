/**
 * Transform library (SPEC_MONITORS_AND_RULES §6.5). Pure, deterministic functions on strings; null stays null
 * (except `null_equals_empty`, which turns null into "" so NULL and "" compare equal).
 */
import { Decimal, parseTimestamp } from '../compare/normalize';
import type { Transform } from './types';

const NUMERIC = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Transforms that take no argument (written as a bare name in YAML). */
export const BARE_TRANSFORMS = [
  'trim',
  'collapse_spaces',
  'lower',
  'upper',
  'digits_only',
  'alnum_only',
  'strip_leading_zeros',
  'date_only',
  'null_equals_empty',
] as const;
/** Transforms written `{ name: "text" }`. */
export const STRING_ARG_TRANSFORMS = ['strip_leading', 'strip_trailing', 'remove_chars'] as const;
/** Transforms written `{ name: n }` with n a whole number of decimal places. */
export const PLACES_TRANSFORMS = ['round', 'truncate'] as const;
/** `{ time_shift_hours: n }` (§6.5): compares two values, so it is the last step of a chain. */
export const MAX_SHIFT_HOURS = 14;

export const MAX_PATTERN_LENGTH = 200;

/** `{ map: name }` (FH §3): a translation table name, as the `id_translation` check returns it. */
export const MAP_NAME = /^[a-z][a-z0-9_]{0,62}$/;

/** Values a run supplies to transforms: translation tables for `map`, by name (source value → target value). */
export interface TransformContext {
  maps?: Readonly<Record<string, ReadonlyMap<string, string>>>;
}

/**
 * Why a `replace` pattern is not allowed, or null when it is fine. RE2-safe subset (§6.5): no lookaround,
 * no backreferences, at most 200 characters, and it must compile.
 */
export function replacePatternProblem(pattern: string): string | null {
  if (pattern === '') return 'must not be empty';
  if (pattern.length > MAX_PATTERN_LENGTH) return `is longer than ${MAX_PATTERN_LENGTH} characters`;
  if (/\(\?<?[=!]/.test(pattern)) return 'uses lookaround, which is not allowed';
  if (/\\[1-9]|\\k</.test(pattern)) return 'uses a backreference, which is not allowed';
  try {
    new RegExp(pattern, 'g');
  } catch (e) {
    return `is not a valid regular expression: ${(e as Error).message}`;
  }
  return null;
}

const replaceCache = new Map<string, RegExp>();
function replaceRegex(pattern: string): RegExp {
  let r = replaceCache.get(pattern);
  if (!r) {
    r = new RegExp(pattern, 'g');
    if (replaceCache.size > 500) replaceCache.clear();
    replaceCache.set(pattern, r);
  }
  return r;
}

export const MAX_DECIMAL_PLACES = 38;

function canonical(d: Decimal): string {
  return d.isZero() ? '0' : d.toFixed();
}

function decimalPlaces(v: string, places: number, mode: 'half_up' | 'down'): string {
  const s = v.trim();
  if (!NUMERIC.test(s)) return v;
  return canonical(new Decimal(s).toDecimalPlaces(places, mode === 'down' ? Decimal.ROUND_DOWN : Decimal.ROUND_HALF_UP));
}

function dateOnly(v: string): string {
  const s = v.trim();
  if (DATE_ONLY.test(s)) return s;
  const ts = parseTimestamp(s);
  return ts ? ts.slice(0, 10) : v;
}

export function applyTransform(value: string | null, t: Transform): string | null {
  if (value === null) return t.op === 'null_equals_empty' ? '' : null;
  switch (t.op) {
    case 'trim':
      return value.trim();
    case 'collapse_spaces':
      return value.replace(/\s+/g, ' ');
    case 'lower':
      return value.toLowerCase();
    case 'upper':
      return value.toUpperCase();
    case 'digits_only':
      return value.replace(/[^0-9]/g, '');
    case 'alnum_only':
      return value.replace(/[^\p{L}\p{N}]/gu, '');
    case 'strip_leading_zeros':
      return value.replace(/^0+(?=\d)/, '');
    case 'date_only':
      return dateOnly(value);
    case 'null_equals_empty':
      return value;
    case 'strip_leading':
      return t.arg !== '' && value.startsWith(t.arg) ? value.slice(t.arg.length) : value;
    case 'strip_trailing':
      return t.arg !== '' && value.endsWith(t.arg) ? value.slice(0, value.length - t.arg.length) : value;
    case 'remove_chars': {
      const remove = new Set(Array.from(t.arg));
      return Array.from(value)
        .filter((c) => !remove.has(c))
        .join('');
    }
    case 'round':
      return decimalPlaces(value, t.arg, 'half_up');
    case 'truncate':
      return decimalPlaces(value, t.arg, 'down');
    case 'replace':
      // Function replacer: `with` is literal text ($1 etc. are not expanded).
      return value.replace(replaceRegex(t.pattern), () => t.with);
    case 'time_shift_hours':
    case 'map':
      // Compare or translate between two values (see equalAfter): on one value they change nothing.
      return value;
  }
}

export function applyTransforms(value: string | null, chain: readonly Transform[]): string | null {
  let v = value;
  for (const t of chain) v = applyTransform(v, t);
  return v;
}

/**
 * `equal_after`: both values are equal after the chain. One side null and the other not is never equal.
 * A final `{ time_shift_hours: n }` instead holds when, after the earlier steps, both values are timestamps
 * and the target is exactly n hours after the source (offsets honoured; values without one read as UTC).
 */
export function equalAfter(source: string | null, target: string | null, chain: readonly Transform[], ctx: TransformContext = {}): boolean {
  if (chain.some((t) => t.op === 'map')) {
    // `map` translates the source side only; a value without a translation stays as it is.
    let s = source;
    let t = target;
    for (const step of chain) {
      if (step.op === 'map') {
        const translated = s === null ? undefined : ctx.maps?.[step.arg]?.get(s);
        if (translated !== undefined) s = translated;
      } else if (step.op === 'time_shift_hours') {
        return equalAfter(s, t, [step]);
      } else {
        s = applyTransform(s, step);
        t = applyTransform(t, step);
      }
    }
    return s === t;
  }
  const last = chain.at(-1);
  if (last?.op === 'time_shift_hours') {
    const before = chain.slice(0, -1);
    const s = applyTransforms(source, before);
    const t = applyTransforms(target, before);
    if (s === null || t === null) return false;
    const a = parseTimestamp(s.trim());
    const b = parseTimestamp(t.trim());
    return a !== null && b !== null && Date.parse(b) - Date.parse(a) === last.arg * 3_600_000;
  }
  return applyTransforms(source, chain) === applyTransforms(target, chain);
}
