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

/**
 * "+0.50" / "+0.4%" for two numeric values; null when either is not a number or they are equal.
 * `plain` is the delta without thousands separators ("+1234.50"), for exports.
 */
export function numericDelta(source: string | null, target: string | null): { delta: string; percent: string | null; plain: string } | null {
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
  return { delta, percent, plain: `${sign}${diff.abs().toFixed(scale)}` };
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

/** Stored defect values are cut at this length (SPEC §8.3); a cut value can't be classified. */
const MAX_STORED = 1000;
/** Whitespace as JS `\s` sees it, plus the zero-width characters it doesn't. */
const WHITESPACE = /[\s​-‍⁠]/gu;

/**
 * What kind of text difference two values have (test report 1650, F4); the Difference column
 * shows it for non-numeric mismatches. `null` when the values are equal or both numbers
 * (numericDelta covers those). The first three codes can combine, e.g. `['case', 'accents']`.
 */
export type TextDifference = 'whitespace' | 'case' | 'accents' | 'unicode' | 'format' | 'nullVsValue' | 'different';

const TRANSFORMS = {
  whitespace: (s: string) => s.replace(WHITESPACE, ''),
  case: (s: string) => s.toLowerCase(),
  accents: (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC'),
} as const;
type Transform = keyof typeof TRANSFORMS;
const ORDER: Transform[] = ['whitespace', 'case', 'accents'];
/** Every non-empty subset of ORDER, smallest first, each in ORDER. */
const SUBSETS: Transform[][] = [1, 2, 3].flatMap((size) =>
  Array.from({ length: 7 }, (_, m) => m + 1)
    .map((m) => ORDER.filter((_, i) => m & (1 << i)))
    .filter((s) => s.length === size),
);

export function classifyText(source: string | null, target: string | null): TextDifference[] | null {
  if (source === null && target === null) return null;
  if (source === null || target === null) return ['nullVsValue'];
  if (source === target) return null;
  if (NUMBER.test(source.trim()) && NUMBER.test(target.trim())) return null;
  if (Array.from(source).length >= MAX_STORED || Array.from(target).length >= MAX_STORED) return ['different'];
  const a = source.normalize('NFC');
  const b = target.normalize('NFC');
  if (a === b) return ['unicode'];
  for (const subset of SUBSETS) {
    const apply = (s: string) => subset.reduce((v, k) => TRANSFORMS[k](v), s);
    if (apply(a) === apply(b)) return subset;
  }
  const alnum = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');
  if (alnum(a) !== '' && alnum(a) === alnum(b)) return ['format'];
  return ['different'];
}

export type Segment = string | { mark: string; name: string };

const MARKS: Record<string, { mark: string; name: string }> = {
  '\t': { mark: '⇥', name: 'tab' },
  ' ': { mark: '⍽', name: 'no-break space' },
  ' ': { mark: '⍽', name: 'no-break space' },
  '​': { mark: '∅', name: 'zero-width character' },
  '‌': { mark: '∅', name: 'zero-width character' },
  '‍': { mark: '∅', name: 'zero-width character' },
  '⁠': { mark: '∅', name: 'zero-width character' },
  '﻿': { mark: '∅', name: 'zero-width character' },
  '\r': { mark: '␍', name: 'carriage return' },
};
const SPACE = { mark: '␣', name: 'space' };

/**
 * Splits text so invisible characters can be drawn (test report 1650, F4): leading spaces (when
 * `atStart`) and trailing spaces (when `atEnd`) become marks, as do tabs, no-break and zero-width
 * characters anywhere. A line break gets a mark and keeps its newline.
 */
export function visibleSegments(text: string, atStart: boolean, atEnd: boolean): Segment[] {
  const chars = Array.from(text);
  let lead = 0;
  if (atStart) while (lead < chars.length && chars[lead] === ' ') lead++;
  let trail = chars.length;
  if (atEnd) while (trail > lead && chars[trail - 1] === ' ') trail--;
  const out: Segment[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push(buf);
    buf = '';
  };
  chars.forEach((ch, i) => {
    if ((i < lead || i >= trail) && ch === ' ') {
      flush();
      out.push(SPACE);
    } else if (ch === '\n') {
      flush();
      out.push({ mark: '↵', name: 'line break' });
      buf = '\n';
    } else if (MARKS[ch]) {
      flush();
      out.push(MARKS[ch]);
    } else buf += ch;
  });
  flush();
  return out;
}
