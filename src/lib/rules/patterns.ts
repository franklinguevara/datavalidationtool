/**
 * Pattern detector (SPEC_MONITORS_AND_RULES §9.2). Pure: no I/O, no framework or Prisma imports.
 *
 * Explains *why* two values differ with the same transforms the rules use (§6.5). The output is a list of
 * pattern ids, most specific first; the suggestion engine (§9.3) groups decisions by the first one and turns
 * it back into a rule with `patternRule`.
 */
import { Decimal, parseTimestamp } from '../compare/normalize';
import { applyTransforms, BARE_TRANSFORMS, MAX_SHIFT_HOURS } from './transforms';
import type { Transform } from './types';

export interface PatternInput {
  type: string;
  column: string | null;
  sourceValue: string | null;
  targetValue: string | null;
}

export const UNEXPLAINED = 'unexplained';
const VALUE_MISMATCH = 'VALUE_MISMATCH';
const NUMERIC = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

const t = (op: (typeof BARE_TRANSFORMS)[number]): Transform => ({ op });

/** §9.2 single transforms, in the fixed order. */
const SINGLES: readonly (readonly [string, Transform[]])[] = (
  ['trim', 'collapse_spaces', 'lower', 'strip_leading_zeros', 'digits_only', 'alnum_only', 'date_only', 'null_equals_empty'] as const
).map((op) => [`eq:${op}`, [t(op)]] as const);

/** §9.2 pairs. `+1` is stripped before `digits_only` removes the plus sign. */
const PAIRS: readonly (readonly [string, Transform[]])[] = [
  ['eq:digits_only+strip_leading:1', [t('digits_only'), { op: 'strip_leading', arg: '1' }]],
  ['eq:strip_leading:+1+digits_only', [{ op: 'strip_leading', arg: '+1' }, t('digits_only')]],
  ['eq:trim+upper', [t('trim'), t('upper')]],
  ['eq:trim+strip_leading_zeros', [t('trim'), t('strip_leading_zeros')]],
];

const CHAINS = new Map<string, Transform[]>([...SINGLES, ...PAIRS]);
/** Transforms that can reduce two different values to the same empty string: that is no explanation. */
const EMPTYING = new Set(['digits_only', 'alnum_only']);

/** Upper bounds of the numeric difference buckets (§9.2); beyond the last → `gt100`. */
export const NUMERIC_BUCKETS = ['0.01', '0.05', '0.1', '0.5', '1', '5', '10', '100'] as const;
const MAX_ROUND = 6;

function toDecimal(v: string | null): Decimal | null {
  if (v === null) return null;
  const s = v.trim();
  return NUMERIC.test(s) ? new Decimal(s) : null;
}

function bucket(d: Decimal): string {
  for (const b of NUMERIC_BUCKETS) if (d.lte(b)) return b;
  return 'gt100';
}

function equalises(id: string, chain: Transform[], s: string | null, tv: string | null): boolean {
  const a = applyTransforms(s, chain);
  const b = applyTransforms(tv, chain);
  if (a === null || a !== b) return false;
  if (a === '' && chain.some((x) => EMPTYING.has(x.op)) && (s ?? '') !== (tv ?? '')) return false;
  // null_equals_empty explains only NULL vs "" (otherwise it is the identity).
  if (id === 'eq:null_equals_empty') return (s === null) !== (tv === null);
  return true;
}

function timeShiftHours(s: string | null, tv: string | null): number | null {
  if (s === null || tv === null) return null;
  const a = parseTimestamp(s.trim());
  const b = parseTimestamp(tv.trim());
  if (!a || !b) return null;
  const ms = Date.parse(b) - Date.parse(a);
  if (ms === 0 || ms % 3_600_000 !== 0) return null;
  const h = ms / 3_600_000;
  return Math.abs(h) <= MAX_SHIFT_HOURS ? h : null;
}

/** Pattern ids explaining the difference, most specific first; `['unexplained']` when nothing does. */
export function detectPatterns(d: PatternInput): string[] {
  if (d.type.toUpperCase() !== VALUE_MISMATCH) return [`struct:${d.type.toUpperCase()}`];
  const s = d.sourceValue;
  const tv = d.targetValue;
  const out: string[] = [];
  for (const [id, chain] of [...SINGLES, ...PAIRS]) if (equalises(id, chain, s, tv)) out.push(id);

  const ds = toDecimal(s);
  const dt = toDecimal(tv);
  if (ds && dt && !ds.eq(dt)) {
    // The most decimal places that still equalise is the most specific explanation (D-132).
    for (let n = MAX_ROUND; n >= 0; n--) {
      if (ds.toDecimalPlaces(n, Decimal.ROUND_HALF_UP).eq(dt.toDecimalPlaces(n, Decimal.ROUND_HALF_UP))) {
        out.push(`eq:round:${n}`);
        break;
      }
    }
  }
  const shift = timeShiftHours(s, tv);
  if (shift !== null) out.push(`eq:time_shift:${shift}`);
  if (ds && dt && !ds.eq(dt)) {
    const diff = ds.minus(dt).abs();
    out.push(`num:abs:${bucket(diff)}`);
    if (!ds.isZero()) out.push(`num:pct:${bucket(diff.dividedBy(ds.abs()).times(100))}`);
  }
  return out.length ? out : [UNEXPLAINED];
}

/** The most specific pattern (what decisions are grouped by, §9.3). */
export function primaryPattern(patterns: readonly string[]): string {
  return patterns[0] ?? UNEXPLAINED;
}

/** The numeric difference a `num:*` pattern measures, as a decimal string (abs, or % of the source). */
export function numericDifference(kind: 'abs' | 'pct', source: string | null, target: string | null): string | null {
  const s = toDecimal(source);
  const tv = toDecimal(target);
  if (!s || !tv) return null;
  const diff = s.minus(tv).abs();
  if (kind === 'abs') return diff.toFixed();
  return s.isZero() ? null : diff.dividedBy(s.abs()).times(100).toFixed();
}

/** Rounds a difference up to a clean step: 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 50, … (§9.3 tolerance proposal). */
export function cleanStep(value: string): string {
  const v = new Decimal(value).abs();
  let step = new Decimal('0.01');
  for (;;) {
    if (v.lte(step)) return step.toFixed();
    const half = step.times(5);
    if (v.lte(half)) return half.toFixed();
    step = step.times(10);
  }
}

/** What a rule needs to catch the differences of one pattern; null when the pattern cannot become a rule. */
export type PatternRule =
  | { kind: 'equal_after'; chain: Transform[] }
  | { kind: 'numeric'; measure: 'abs' | 'pct' }
  | { kind: 'defect_type'; defectType: string };

/**
 * `eq:*` → `equal_after`, `num:*` → a tolerance (value from the evidence), `struct:*` → a rule on the defect
 * type, `eq:time_shift:n` → `{ time_shift_hours: n }`. `unexplained` → null.
 */
export function patternRule(pattern: string): PatternRule | null {
  const chain = CHAINS.get(pattern);
  if (chain) return { kind: 'equal_after', chain };
  const round = /^eq:round:(\d)$/.exec(pattern);
  if (round) return { kind: 'equal_after', chain: [{ op: 'round', arg: Number(round[1]) }] };
  const shift = /^eq:time_shift:(-?\d+)$/.exec(pattern);
  if (shift) return { kind: 'equal_after', chain: [{ op: 'time_shift_hours', arg: Number(shift[1]) }] };
  const num = /^num:(abs|pct):/.exec(pattern);
  if (num) return { kind: 'numeric', measure: num[1] as 'abs' | 'pct' };
  const struct = /^struct:([A-Z_]+)$/.exec(pattern);
  if (struct) return { kind: 'defect_type', defectType: struct[1] };
  return null;
}

/** A short, human description of a pattern, for the suggestions tab. */
export function describePattern(pattern: string): string {
  const chain = CHAINS.get(pattern);
  if (chain) return `Equal after ${chain.map(transformLabel).join(' then ')}`;
  let m = /^eq:round:(\d)$/.exec(pattern);
  if (m) return `Equal after rounding to ${m[1]} decimal place${m[1] === '1' ? '' : 's'}`;
  m = /^eq:time_shift:(-?\d+)$/.exec(pattern);
  if (m) return `Timestamps ${Math.abs(Number(m[1]))} hour${Math.abs(Number(m[1])) === 1 ? '' : 's'} apart`;
  m = /^num:(abs|pct):(.+)$/.exec(pattern);
  if (m) {
    const unit = m[1] === 'pct' ? '%' : '';
    return m[2] === 'gt100' ? `Numbers differ by more than 100${unit}` : `Numbers differ by at most ${m[2]}${unit}`;
  }
  m = /^struct:(.+)$/.exec(pattern);
  if (m) return `Structural: ${m[1]!.toLowerCase().replace(/_/g, ' ')}`;
  return 'No pattern found';
}

export function transformLabel(x: Transform): string {
  switch (x.op) {
    case 'strip_leading':
    case 'strip_trailing':
    case 'remove_chars':
      return `${x.op} "${x.arg}"`;
    case 'round':
    case 'truncate':
    case 'time_shift_hours':
      return `${x.op} ${x.arg}`;
    case 'replace':
      return `replace /${x.pattern}/`;
    default:
      return x.op;
  }
}
