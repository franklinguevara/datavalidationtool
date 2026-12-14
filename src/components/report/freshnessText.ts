/**
 * Freshness line for the run report header (SPEC_MONITORS_AND_RULES §2.5, §12.5). Pure. Runs record when
 * the check passed (`freshnessReadyAt`); older runs only the attempt count, so the line says "on attempt n".
 */
export interface FreshnessFacts {
  /** The monitor had a freshness check when the run started (snapshot). */
  configured: boolean;
  sides: ('source' | 'target')[];
  attempts: number;
  status: string;
  /** When the check passed; null for older runs. */
  readyAt?: Date | null;
}

export type FreshnessLine = {
  kind: 'ready' | 'waiting' | 'notReady';
  attempts: number;
  readyAt: Date | null;
  sides: ('source' | 'target')[];
} | null;

export function freshnessLine(f: FreshnessFacts): FreshnessLine {
  if (!f.configured || f.attempts <= 0) return null;
  if (f.status === 'NOT_READY') return { kind: 'notReady', attempts: f.attempts, sides: f.sides, readyAt: null };
  if (f.status === 'RUNNING') return { kind: 'waiting', attempts: f.attempts, sides: f.sides, readyAt: null };
  if (f.status === 'ERROR' || f.status === 'SKIPPED') return null;
  return { kind: 'ready', attempts: f.attempts, sides: f.sides, readyAt: f.readyAt ?? null };
}

/** Which sides a snapshot's freshness config checks. */
export function freshnessSides(cfg: unknown): ('source' | 'target')[] {
  const c = (cfg && typeof cfg === 'object' ? cfg : {}) as { sourceSql?: unknown; targetSql?: unknown };
  return [
    ...(typeof c.sourceSql === 'string' && c.sourceSql.trim() ? (['source'] as const) : []),
    ...(typeof c.targetSql === 'string' && c.targetSql.trim() ? (['target'] as const) : []),
  ];
}
