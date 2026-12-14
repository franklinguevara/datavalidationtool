/**
 * P2 §5.2 acceptance-rule matching. Pure. (Statuses come from tiers: ./status.ts, D-122.)
 */

export interface RuleLike {
  id: string;
  checkName: string;
  defectType: string;
  key: unknown; // JSON or null = any key
  column: string | null; // null = any column
  enabled: boolean;
  expiresAt: Date | null;
}

export interface DefectLike {
  type: string;
  key: unknown;
  column: string | null;
}

/** Key-order-independent JSON for comparing defect keys. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, val]) => `${JSON.stringify(k)}:${canonicalJson(val)}`).join(',')}}`;
}

export function ruleIsActive(rule: Pick<RuleLike, 'enabled' | 'expiresAt'>, now: Date): boolean {
  return rule.enabled && (rule.expiresAt === null || rule.expiresAt.getTime() > now.getTime());
}

export function ruleMatches(rule: RuleLike, checkName: string, defect: DefectLike, now: Date): boolean {
  if (!ruleIsActive(rule, now)) return false;
  if (rule.checkName !== checkName || rule.defectType !== defect.type) return false;
  if (rule.column !== null && rule.column !== defect.column) return false;
  if (rule.key !== null && rule.key !== undefined && canonicalJson(rule.key) !== canonicalJson(defect.key)) return false;
  return true;
}

/** The first matching rule (oldest first, as given), or null. */
export function matchingRule<R extends RuleLike>(rules: readonly R[], checkName: string, defect: DefectLike, now: Date): R | null {
  return rules.find((r) => ruleMatches(r, checkName, defect, now)) ?? null;
}
