import { compareResults, type Defect, type DefectSummary } from '@/lib/compare';
import type { DbConnector, QueryResult } from '@/lib/connectors/types';
import { capPerTier, classify, countTiers, tierMatchStats, type Classification, type RuleSet, type StoredMatchStats, type TierCounts, type TransformContext } from '@/lib/rules';
import { parseChecksFile } from '@/lib/sql-parser';
import { bindWindow, usesWindow, type Engine, type TimeWindow } from '@/lib/windows';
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
  /** Stored defects (capped). With classification, each carries its tier and rule name. */
  defects: (Defect & Partial<Classification>)[];
  defectSummary: DefectSummary | null;
  /** Exact raw tier counts over ALL differences of the check; undefined when not classified or ERROR. */
  tierCounts?: TierCounts;
  /** Result column names in query order, when the query ran (D-098). */
  sourceColumns?: string[];
  targetColumns?: string[];
  /** Match statistics (MR §7.3) when the comparison ran. */
  rowsCompared?: number;
  rowsIdentical?: number;
  matchStats?: StoredMatchStats;
  /** Keys of identical rows when the monitor keeps them (at most MATCHED_KEYS_MAX). */
  matchedKeys?: Record<string, string | null>[];
}

/** MR §7.3: at most this many matched keys are kept per check; beyond that, counts only with a note. */
export const MATCHED_KEYS_MAX = 100_000;

export interface CheckRunOptions {
  sourceTimeoutMs: number;
  targetTimeoutMs: number;
  maxRows: number;
  maxDefects: number;
  /**
   * Classification (SPEC_MONITORS_AND_RULES §7.1): a rule set, or null for "no rule set" (every
   * difference REVIEW, A2). Undefined = do not classify.
   */
  ruleSet?: RuleSet | null;
  /**
   * The run window for `{{window_start}}`/`{{window_end}}` (SPEC_MONITORS_AND_RULES §2.4): null when the
   * project has no schedule. Checks without placeholders ignore it.
   */
  window?: TimeWindow | null;
  /** The project timezone (wall-clock values for engines without a time zone type). */
  timezone?: string;
  /** Each side's engine, for the bind syntax. Required when a check uses the window. */
  sourceEngine?: Engine;
  targetEngine?: Engine;
  /**
   * Connection slots (SPEC_MONITORS_AND_RULES §3): called before each side's query; the query runs only
   * once it resolves and the lease is released in `finally`. A rejection (e.g. "connection busy") makes
   * that side fail like a query error. Undefined = no slots (unit tests).
   */
  gate?: (side: 'SOURCE' | 'TARGET', checkName: string) => Promise<{ release(): Promise<void> }>;
  /** MR §7.3: keep the keys of identical rows (keyed checks). */
  keepMatchedKeys?: boolean;
}

export const NO_WINDOW_MESSAGE =
  'This check uses {{window_start}}/{{window_end}}, but this run has no window (give the monitor a window or run it with a custom window)';

/** One side's SQL ready to run: placeholders become the engine's bind markers (never substituted text). */
function prepareSide(sql: string, engine: Engine | undefined, o: CheckRunOptions, windowTz?: string | null): { sql: string; params?: unknown[] } | { error: string } {
  if (!usesWindow(sql)) return { sql };
  if (!o.window) return { error: NO_WINDOW_MESSAGE };
  if (!engine) return { error: 'This check uses a time window, but the connection engine is unknown' };
  try {
    return bindWindow(sql, engine, o.window, windowTz || o.timezone || 'UTC');
  } catch (e) {
    return { error: message(e) };
  }
}

/**
 * Classifies a comparison's differences and caps them per tier (§7.1): Extreme, then Review, then
 * Expected are kept, so the cap never drops an important difference. Counts are exact.
 */
export function classifyAndCap(
  checkName: string,
  all: Defect[],
  defectCount: number,
  ruleSet: RuleSet | null,
  maxDefects: number,
  stats: Parameters<typeof tierMatchStats>[0],
  ctx: TransformContext = {},
): { defects: (Defect & Classification)[]; tierCounts: TierCounts; matchStats: StoredMatchStats; all: (Defect & Classification)[] } {
  if (!ruleSet) {
    // A2: every difference is REVIEW; the comparison already capped and counted them.
    const review = all.map((d) => ({ ...d, tier: 'REVIEW' as const, ruleName: null }));
    return { defects: review.slice(0, maxDefects), tierCounts: { expected: 0, review: defectCount, extreme: 0 }, matchStats: tierMatchStats(stats, null), all: review };
  }
  const classified = classify(ruleSet, checkName, all, ctx);
  return { defects: capPerTier(classified, maxDefects), tierCounts: countTiers(classified.map((d) => d.tier)), matchStats: tierMatchStats(stats, classified), all: classified };
}

export const errorOutcome = (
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

  const src = prepareSide(check.sourceSql, o.sourceEngine, o, check.sourceWindowTz);
  if ('error' in src) return errorOutcome(check, 'SOURCE', src.error);
  const tgt = prepareSide(check.targetSql, o.targetEngine, o, check.targetWindowTz);
  if ('error' in tgt) return errorOutcome(check, 'TARGET', tgt.error);

  const timed = async (side: 'SOURCE' | 'TARGET', c: DbConnector, q: { sql: string; params?: unknown[] }, timeoutMs: number) => {
    let lease: { release(): Promise<void> } | null = null;
    try {
      lease = o.gate ? await o.gate(side, check.name) : null;
    } catch (e) {
      return { ok: false as const, error: message(e), durationMs: 0 };
    }
    const start = Date.now(); // query time only, not the wait for a slot
    try {
      return { ok: true as const, result: await c.query(q.sql, { timeoutMs, maxRows: o.maxRows, ...(q.params ? { params: q.params } : {}) }) };
    } catch (e) {
      return { ok: false as const, error: message(e), durationMs: Date.now() - start };
    } finally {
      await lease?.release().catch(() => undefined);
    }
  };
  const [s, t] = await Promise.all([
    timed('SOURCE', source, src, o.sourceTimeoutMs),
    timed('TARGET', target, tgt, o.targetTimeoutMs),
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
    // With a rule set every difference is needed to classify and count exactly; rows are already
    // bounded by DVT_MAX_ROWS_PER_CHECK, and the per-tier cap applies after classification.
    const all = Boolean(o.ruleSet);
    const r = compareResults(s.result, t.result, {
      ...check,
      maxDefects: all ? Number.MAX_SAFE_INTEGER : o.maxDefects,
      matchedKeysLimit: o.keepMatchedKeys ? MATCHED_KEYS_MAX : 0,
    });
    if (r.status === 'ERROR') return errorOutcome(check, null, r.errorMessage, durations);
    const match = { rowsCompared: r.stats.rowsCompared, rowsIdentical: r.stats.rowsIdentical, matchedKeys: r.stats.matchedKeys?.keys };
    if (o.ruleSet !== undefined) {
      let c: ReturnType<typeof classifyAndCap>;
      try {
        c = classifyAndCap(check.name, r.defects, r.defectCount, o.ruleSet, o.maxDefects, r.stats);
      } catch (e) {
        return errorOutcome(check, null, `Classification failed: ${message(e)}`, durations);
      }
      return {
        checkName: check.name,
        status: r.status,
        errorSide: null,
        errorMessage: null,
        ...durations,
        defectCount: r.defectCount,
        defects: c.defects,
        defectSummary: r.defectSummary,
        tierCounts: c.tierCounts,
        ...match,
        matchStats: c.matchStats,
      };
    }
    return {
      checkName: check.name,
      status: r.status,
      errorSide: null,
      errorMessage: null,
      ...durations,
      defectCount: r.defectCount,
      defects: r.defects,
      defectSummary: r.defectSummary,
      ...match,
    };
  } catch (e) {
    return errorOutcome(check, null, `Comparison failed: ${message(e)}`, durations);
  }
}

export type SideQuery = { ok: true; result: QueryResult } | { ok: false; error: string; durationMs: number };

/**
 * One side of a check on its own (flow monitors, SPEC_FLOW_HEALTH §3): the read-only guard, the window bound
 * as parameters, a connection slot held for the query, and the row limit. Never throws.
 */
export async function querySide(
  sql: string,
  connector: DbConnector,
  o: { engine: Engine | undefined; windowTz?: string | null; window: TimeWindow | null; timezone: string; timeoutMs: number; maxRows: number; acquire?: () => Promise<{ release(): Promise<void> | void }> },
): Promise<SideQuery> {
  const violation = readOnlyViolation(sql);
  if (violation) return { ok: false, error: `Blocked by the read-only guard: ${violation}`, durationMs: 0 };
  const q = prepareSide(sql, o.engine, { window: o.window, timezone: o.timezone } as CheckRunOptions, o.windowTz);
  if ('error' in q) return { ok: false, error: q.error, durationMs: 0 };
  let lease: { release(): Promise<void> | void } | null = null;
  try {
    lease = o.acquire ? await o.acquire() : null;
  } catch (e) {
    return { ok: false, error: message(e), durationMs: 0 };
  }
  const start = Date.now();
  try {
    const result = await connector.query(q.sql, { timeoutMs: o.timeoutMs, maxRows: o.maxRows, ...(q.params ? { params: q.params } : {}) });
    if (result.truncated) return { ok: false, error: `Result exceeds DVT_MAX_ROWS_PER_CHECK (${o.maxRows} rows): narrow the query`, durationMs: result.durationMs };
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: message(e), durationMs: Date.now() - start };
  } finally {
    await Promise.resolve(lease?.release()).catch(() => undefined);
  }
}
