/**
 * P2 §5.2: effective statuses after defect acceptance, and acceptance-rule matching. Pure.
 */

export type RawCheckStatus = 'PASS' | 'FAIL' | 'ERROR';
export type CheckStatus = RawCheckStatus | 'ACCEPTED';
export type RunStatus = 'RUNNING' | 'PASSED' | 'FAILED' | 'ERROR' | 'SKIPPED' | 'PASSED_WITH_EXCEPTIONS' | 'NOT_READY';

/**
 * A failing check becomes ACCEPTED only when it has defects, all of them were stored
 * (`defectCount == defectsStored`, i.e. not capped) and every stored defect is accepted.
 */
export function effectiveCheckStatus(c: {
  rawStatus: RawCheckStatus | CheckStatus;
  defectCount: number;
  defectsStored: number;
  defectsAccepted: number;
}): CheckStatus {
  if (c.rawStatus !== 'FAIL') return c.rawStatus === 'ACCEPTED' ? 'FAIL' : c.rawStatus;
  const fullyAccepted = c.defectCount > 0 && c.defectCount === c.defectsStored && c.defectsAccepted === c.defectsStored;
  return fullyAccepted ? 'ACCEPTED' : 'FAIL';
}

/** A FAILED run whose checks are all PASS or ACCEPTED (at least one ACCEPTED) is PASSED_WITH_EXCEPTIONS. */
export function effectiveRunStatus(rawStatus: RunStatus, checkStatuses: readonly CheckStatus[]): RunStatus {
  if (rawStatus !== 'FAILED') return rawStatus;
  const allOk = checkStatuses.length > 0 && checkStatuses.every((s) => s === 'PASS' || s === 'ACCEPTED');
  return allOk && checkStatuses.includes('ACCEPTED') ? 'PASSED_WITH_EXCEPTIONS' : 'FAILED';
}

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
