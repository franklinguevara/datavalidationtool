import 'server-only';
import { auditQuerySchema, type AuditQuery } from '@/lib/validation/audit';

/** Page search params → audit filters; invalid values are dropped rather than failing the page. */
export function auditQueryFromSearchParams(sp: Record<string, string | string[] | undefined>): AuditQuery {
  const flat = Object.fromEntries(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''));
  const parsed = auditQuerySchema.safeParse(flat);
  if (parsed.success) return parsed.data;
  const bad = new Set(parsed.error.issues.map((i) => String(i.path[0])));
  return auditQuerySchema.parse(Object.fromEntries(Object.entries(flat).filter(([k]) => !bad.has(k))));
}
