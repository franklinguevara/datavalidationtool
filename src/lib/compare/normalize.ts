import DecimalBase from 'decimal.js';

/** decimal.js rounds arithmetic to 20 significant digits by default; DB numerics can be far wider. */
export const Decimal = DecimalBase.clone({ precision: 1000, toExpNeg: -1000, toExpPos: 1000 });
export type Decimal = InstanceType<typeof Decimal>;

/** SPEC §8.2 step 2. */
export interface NormalizedValue {
  kind: 'null' | 'number' | 'timestamp' | 'string';
  /** Display form (canonical number, ISO UTC timestamp, trimmed string); null for SQL NULL. */
  text: string | null;
  /** Comparison form: equal `cmp` ⇔ equal values (tolerance aside). */
  cmp: string;
}

export interface NormalizeFlags {
  trim: boolean;
  caseInsensitive: boolean;
}

const NULL_CMP = '\u0000NULL';
const NULL_VALUE: NormalizedValue = { kind: 'null', text: null, cmp: NULL_CMP };

const NUMERIC = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

function canonicalNumber(s: string): string {
  const d = new Decimal(s);
  if (d.isZero()) return '0';
  // Avoid gigantic expansions for absurd exponents.
  if (Math.abs(d.e) > 1000) return d.toString();
  return d.toFixed();
}

/**
 * Parses a timestamp string; values without a zone are UTC wall-clock (SPEC §8.2).
 * Returns ISO-8601 UTC at millisecond precision (fractions truncated), or null if not a valid timestamp.
 */
export function parseTimestamp(s: string): string | null {
  const m = TIMESTAMP.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec = '0', frac = '', zone] = m;
  const Y = +y,
    M = +mo,
    D = +d,
    H = +h,
    MI = +mi,
    S = +sec;
  if (M < 1 || M > 12 || D < 1 || H > 23 || MI > 59 || S > 59) return null;
  const ms = +(frac + '000').slice(0, 3);
  const dt = new Date(0);
  dt.setUTCFullYear(Y, M - 1, D);
  if (dt.getUTCMonth() !== M - 1 || dt.getUTCDate() !== D) return null;
  dt.setUTCHours(H, MI, S, ms);
  let offsetMin = 0;
  if (zone && zone.toUpperCase() !== 'Z') {
    const sign = zone[0] === '-' ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    offsetMin = sign * (+digits.slice(0, 2) * 60 + +(digits.slice(2, 4) || '0'));
  }
  return new Date(dt.getTime() - offsetMin * 60_000).toISOString();
}

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  if (typeof v === 'bigint') return v.toString();
  return JSON.stringify(v) ?? 'null';
}

function fromString(raw: string, f: NormalizeFlags): NormalizedValue {
  const s = f.trim ? raw.trim() : raw;
  if (NUMERIC.test(s)) {
    const text = canonicalNumber(s);
    return { kind: 'number', text, cmp: text };
  }
  if (s.length >= 16 && s.length <= 40) {
    const ts = parseTimestamp(s);
    if (ts) return { kind: 'timestamp', text: ts, cmp: ts };
  }
  return { kind: 'string', text: s, cmp: f.caseInsensitive ? s.toLowerCase() : s };
}

export function normalizeValue(v: unknown, f: NormalizeFlags): NormalizedValue {
  if (v === null || v === undefined) return NULL_VALUE;
  if (typeof v === 'string') return fromString(v, f);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return fromString(String(v), f);
    const text = canonicalNumber(String(v));
    return { kind: 'number', text, cmp: text };
  }
  if (typeof v === 'bigint') {
    const text = v.toString();
    return { kind: 'number', text, cmp: text };
  }
  if (typeof v === 'boolean') return fromString(String(v), f);
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return fromString('Invalid Date', f);
    const text = v.toISOString();
    return { kind: 'timestamp', text, cmp: text };
  }
  if (v instanceof Uint8Array) {
    let text = '';
    for (const byte of v) text += byte.toString(16).padStart(2, '0');
    return { kind: 'string', text, cmp: text };
  }
  if (typeof v === 'object') {
    const text = canonicalJson(v);
    return { kind: 'string', text, cmp: f.caseInsensitive ? text.toLowerCase() : text };
  }
  return fromString(String(v), f);
}

/** Equality with absolute numeric tolerance (inclusive). */
export function valuesEqual(a: NormalizedValue, b: NormalizedValue, tolerance: Decimal | string): boolean {
  if (a.cmp === b.cmp) return true;
  if (a.kind !== 'number' || b.kind !== 'number') return false;
  const tol = tolerance instanceof Decimal ? tolerance : new Decimal(tolerance);
  if (tol.isZero()) return false;
  return new Decimal(a.text!).minus(b.text!).abs().lte(tol);
}
