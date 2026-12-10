import { compareResults, type Defect, type DefectSummary } from '@/lib/compare';
import type { DbConnector, QueryResult } from '@/lib/connectors/types';
import { parseChecksFile } from '@/lib/sql-parser';
import type { SnapshotCheck } from './snapshot';

export type Side = 'SOURCE' | 'TARGET';

export interface CheckOutcome {
  checkName: string;
  status: 'PASS' | 'FAIL' | 'ERROR';
  errorSide: Side | null;
  errorMessage: string | null;
  sourceRowCount: number | null;
  targetRowCount: number | null;
  sourceDurationMs: number | null;
  targetDurationMs: number | null;
  defectCount: number;
  defects: Defect[];
  defectSummary: DefectSummary | null;
  /** Result column names in query order, when the query ran (D-098). */
  sourceColumns?: string[];
  targetColumns?: string[];
}

export interface CheckRunOptions {
  sourceTimeoutMs: number;
  targetTimeoutMs: number;
  maxRows: number;
  maxDefects: number;
}

const errorOutcome = (
  check: SnapshotCheck,
  side: Side | null,
  message: string,
  extra: Partial<CheckOutcome> = {},
): CheckOutcome => ({
  checkName: check.name,
  status: 'ERROR',
  errorSide: side,
  errorMessage: message,
  sourceRowCount: null,
  targetRowCount: null,
  sourceDurationMs: null,
  targetDurationMs: null,
  defectCount: 0,
  defects: [],
  defectSummary: null,
  ...extra,
});

/** Defense in depth: re-validate the stored SQL with the read-only parser before executing it. */
export function readOnlyViolation(sql: string): string | null {
  const r = parseChecksFile(`-- @check: guard\n${sql}`);
  return r.errors.length ? r.errors.map((e) => e.message).join('; ') : null;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * One check of SPEC §8.1: both queries in parallel → errors/truncation → compare. Never throws:
 * every failure becomes an ERROR outcome so the run continues.
 */
export async function runCheck(
  check: SnapshotCheck,
  source: DbConnector,
  target: DbConnector,
  o: CheckRunOptions,
): Promise<CheckOutcome> {
  for (const [side, sql] of [
    ['SOURCE', check.sourceSql],
    ['TARGET', check.targetSql],
  ] as const) {
    const violation = readOnlyViolation(sql);
    if (violation) return errorOutcome(check, side, `Blocked by the read-only guard: ${violation}`);
  }

  const timed = async (c: DbConnector, sql: string, timeoutMs: number) => {
    const start = Date.now();
    try {
      return { ok: true as const, result: await c.query(sql, { timeoutMs, maxRows: o.maxRows }) };
    } catch (e) {
      return { ok: false as const, error: message(e), durationMs: Date.now() - start };
    }
  };
  const [s, t] = await Promise.all([
    timed(source, check.sourceSql, o.sourceTimeoutMs),
    timed(target, check.targetSql, o.targetTimeoutMs),
  ]);

  const durations = {
    sourceDurationMs: s.ok ? s.result.durationMs : s.durationMs,
    targetDurationMs: t.ok ? t.result.durationMs : t.durationMs,
    sourceRowCount: s.ok ? s.result.rowCount : null,
    targetRowCount: t.ok ? t.result.rowCount : null,
    sourceColumns: s.ok ? s.result.columns.map((c) => c.name) : undefined,
    targetColumns: t.ok ? t.result.columns.map((c) => c.name) : undefined,
  };

  if (!s.ok && !t.ok) {
    return errorOutcome(
      check,
      'SOURCE',
      `Source query failed: ${s.error} | Target query failed: ${t.error}`,
      durations,
    );
  }
  if (!s.ok) return errorOutcome(check, 'SOURCE', `Source query failed: ${s.error}`, durations);
  if (!t.ok) return errorOutcome(check, 'TARGET', `Target query failed: ${t.error}`, durations);

  const truncatedSide = (r: QueryResult, side: Side) =>
    r.truncated
      ? errorOutcome(
          check,
          side,
          `Result exceeds DVT_MAX_ROWS_PER_CHECK (${o.maxRows} rows) on the ${side.toLowerCase()} side: use an aggregate check or narrow the query`,
          durations,
        )
      : null;
  const truncated = truncatedSide(s.result, 'SOURCE') ?? truncatedSide(t.result, 'TARGET');
  if (truncated) return truncated;

  try {
    const r = compareResults(s.result, t.result, { ...check, maxDefects: o.maxDefects });
    if (r.status === 'ERROR') return errorOutcome(check, null, r.errorMessage, durations);
    return {
      checkName: check.name,
      status: r.status,
      errorSide: null,
      errorMessage: null,
      ...durations,
      defectCount: r.defectCount,
      defects: r.defects,
      defectSummary: r.defectSummary,
    };
  } catch (e) {
    return errorOutcome(check, null, `Comparison failed: ${message(e)}`, durations);
  }
}
