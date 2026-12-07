import { canonicalJson, parseTimestamp } from '@/lib/compare';
import { Decimal } from '@/lib/compare/normalize';

/**
 * Driver value → plain JS (SPEC §6.2): numbers/decimals → strings, timestamps → ISO-8601 UTC,
 * dates → YYYY-MM-DD, binary → hex, booleans stay booleans, JSON → canonical JSON string.
 */

export function bytesToHex(b: Uint8Array): string {
  let out = '';
  for (const byte of b) out += byte.toString(16).padStart(2, '0');
  return out;
}

/** Timestamp text with or without offset → ISO UTC (no offset = UTC wall clock). Unparseable text is kept. */
export function timestampTextToIso(text: string): string {
  return parseTimestamp(text) ?? text;
}

export function dateToIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function jsonToCanonical(v: unknown): string {
  if (typeof v === 'string') {
    try {
      return canonicalJson(JSON.parse(v));
    } catch {
      return v;
    }
  }
  return canonicalJson(v);
}

/** Generic fallback for values a driver already converted. */
export function toPlain(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? numberToString(v) : String(v);
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof Uint8Array) return bytesToHex(v);
  if (typeof v === 'object') return canonicalJson(v);
  return String(v);
}

/** Shortest round-trip decimal string, never exponent notation. */
export function numberToString(n: number): string {
  return Object.is(n, -0) ? '0' : new Decimal(n).toFixed();
}
