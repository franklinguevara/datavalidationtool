/**
 * Freshness check verdicts (MR §2.5). Pure: no I/O, no framework imports.
 *
 * A freshness query returns one row with either `ready` (boolean) or `last_loaded_at` (timestamp).
 * With `last_loaded_at` the data is ready when it is ≥ the window end (or ≥ the run start without a window).
 */
import { parseChecksFile } from '../sql-parser/parse';
import { instantOfTimestamp } from '../windows';

export type FreshnessVerdict =
  | { ready: true; detail: string }
  | { ready: false; detail: string }
  /** The query's result cannot be read as a verdict: a configuration problem, not "not ready". */
  | { ready: 'invalid'; detail: string };

const TRUE_TEXT = new Set(['true', 't', '1', 'y', 'yes']);
const FALSE_TEXT = new Set(['false', 'f', '0', 'n', 'no']);

export function freshnessVerdict(
  result: { columns: { name: string }[]; rows: unknown[][] },
  threshold: Date,
  timezone: string,
): FreshnessVerdict {
  if (result.rows.length !== 1) {
    return { ready: 'invalid', detail: `The freshness query must return exactly one row (it returned ${result.rows.length})` };
  }
  const row = result.rows[0]!;
  const idx = (name: string) => result.columns.findIndex((c) => c.name.toLowerCase() === name);
  const readyIdx = idx('ready');
  if (readyIdx >= 0) {
    const v = row[readyIdx];
    const text = typeof v === 'string' ? v.trim().toLowerCase() : typeof v === 'number' ? String(v) : null;
    if (v === true || (text !== null && TRUE_TEXT.has(text))) return { ready: true, detail: 'ready = true' };
    if (v === false || v === null || (text !== null && FALSE_TEXT.has(text))) return { ready: false, detail: `ready = ${v === null ? 'null' : 'false'}` };
    return { ready: 'invalid', detail: 'The ready column must be a boolean' };
  }
  const lastIdx = idx('last_loaded_at');
  if (lastIdx < 0) return { ready: 'invalid', detail: 'The freshness query must return a column named ready or last_loaded_at' };
  const v = row[lastIdx];
  if (v === null || v === undefined) return { ready: false, detail: 'last_loaded_at is null (nothing loaded yet)' };
  const at = v instanceof Date ? v : typeof v === 'string' ? instantOfTimestamp(v, timezone) : null;
  if (!at) return { ready: 'invalid', detail: 'last_loaded_at is not a timestamp' };
  const detail = `last_loaded_at ${at.toISOString()} ${at.getTime() >= threshold.getTime() ? '≥' : '<'} ${threshold.toISOString()}`;
  return at.getTime() >= threshold.getTime() ? { ready: true, detail } : { ready: false, detail };
}

/** Read-only and syntax problems of one freshness query (same rules as checks, SPEC §5.3). */
export function freshnessSqlProblems(sql: string): string[] {
  const parsed = parseChecksFile(`-- @check: freshness\n${sql.trim()}\n`);
  const problems = parsed.errors.map((e) => e.message);
  if (!problems.length && parsed.checks.length !== 1) problems.push('Write exactly one SELECT or WITH query');
  return problems;
}

/** Attempts so far → whether another one is allowed before `maxWaitMinutes` since the run started. */
export function nextFreshnessAttempt(
  startedAt: Date,
  now: Date,
  cfg: { retryEveryMinutes: number; maxWaitMinutes: number },
): Date | null {
  const next = new Date(now.getTime() + cfg.retryEveryMinutes * 60_000);
  return next.getTime() <= startedAt.getTime() + cfg.maxWaitMinutes * 60_000 ? next : null;
}
