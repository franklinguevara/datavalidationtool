import 'server-only';
import { compareResults } from '@/lib/compare';
import type { DbConnector, QueryResult } from '@/lib/connectors/types';
import { TRANSLATION_CHECK, flowCheckNames } from '@/lib/flows/checks';
import { evaluateFlow, type CorrectionRow, type EndingRow, type FlowOutput, type PriorInstance, type StageRow, type System } from '@/lib/flows/engine';
import {
  FLOW_KEY_COLUMN,
  FlowRowsError,
  correctionRows,
  endingRows,
  idIndex,
  keyMapRows,
  keysOf,
  rekey,
  stageRows,
  translationMaps,
  valueTiersOf,
  type ResultLike,
} from '@/lib/flows/rows';
import type { FlowDefinition, FlowStage } from '@/lib/flows/types';
import type { RuleSet, TransformContext } from '@/lib/rules';
import type { Engine, TimeWindow } from '@/lib/windows';
import { classifyAndCap, errorOutcome, querySide, runCheck, type CheckOutcome, type SideQuery } from './check-runner';
import { loadPriorInstances, persistFlowEvaluation, type PersistSummary } from './flow-persist';
import type { SnapshotCheck } from './snapshot';

/**
 * A flow monitor run (SPEC_FLOW_HEALTH §4.1): translation table, key map, stage / ending / correction
 * checks, value comparison keyed by flow key, the engine at the run's clock time, and persistence.
 *
 * Every query holds a slot on its connection (MR §3). If the key map or any check the flow needs fails,
 * the flow is **not evaluated** for this run: instances keep their last state rather than turning
 * Missing because a query failed (D-139). Checks of the query set the flow does not use run as ordinary
 * paired checks.
 */

export type FlowConnection = 'SOURCE' | 'TARGET' | 'BRIDGE';

export interface FlowRunContext {
  runId: string;
  projectId: string;
  monitorId: string;
  buId: string;
  label: string;
  /** The run's clock time: the window end (FH §11, re-evaluating a run gives the same statuses). */
  now: Date;
  window: TimeWindow;
  flow: FlowDefinition;
  flowVersion: number;
  checks: SnapshotCheck[];
  connectors: Record<FlowConnection, DbConnector | null>;
  engines: Record<FlowConnection, Engine | undefined>;
  timeoutsMs: Record<FlowConnection, number>;
  /** The monitor's zone: wall clock for zone-less timestamps (a check's `@window_tz` wins for its side). */
  timezone: string;
  ruleSet: RuleSet | null;
  maxRows: number;
  maxDefects: number;
  gate: (connection: FlowConnection, checkName: string) => Promise<{ release(): Promise<void> | void }>;
  persistOutcome: (o: CheckOutcome) => Promise<void>;
  log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
}

export interface FlowRunResult {
  /** Why the run is an ERROR, or null. */
  statusReason: string | null;
  summary: PersistSummary | null;
}

const SIDE_OF: Record<System, 'SOURCE' | 'TARGET'> = { source: 'SOURCE', target: 'TARGET' };

/** What an ERROR outcome keeps from the queries that ran: counts, durations, columns (never their status). */
const measured = (o: CheckOutcome): Partial<CheckOutcome> => ({
  sourceRowCount: o.sourceRowCount,
  targetRowCount: o.targetRowCount,
  sourceDurationMs: o.sourceDurationMs,
  targetDurationMs: o.targetDurationMs,
  sourceColumns: o.sourceColumns,
  targetColumns: o.targetColumns,
});

/** A check's single-connection result as a CheckResult: rows counted, nothing compared. */
function rowsOutcome(check: SnapshotCheck, q: { source?: SideQuery; target?: SideQuery }, prefix = ''): CheckOutcome {
  const failed = (['source', 'target'] as const).find((s) => q[s] && !q[s]!.ok);
  const dur = (x?: SideQuery) => (x ? (x.ok ? x.result.durationMs : x.durationMs) : null);
  const count = (x?: SideQuery) => (x?.ok ? x.result.rowCount : null);
  const base = { sourceRowCount: count(q.source), targetRowCount: count(q.target), sourceDurationMs: dur(q.source), targetDurationMs: dur(q.target) };
  if (failed) {
    const err = (q[failed] as { error: string }).error;
    return errorOutcome(check, prefix ? null : SIDE_OF[failed], `${prefix}${failed === 'source' ? 'Source' : 'Target'} query failed: ${err}`, base);
  }
  return {
    checkName: check.name,
    status: 'PASS',
    errorSide: null,
    errorMessage: null,
    ...base,
    defectCount: 0,
    defects: [],
    defectSummary: null,
    tierCounts: { expected: 0, review: 0, extreme: 0 },
    sourceColumns: q.source?.ok ? q.source.result.columns.map((c) => c.name) : undefined,
    targetColumns: q.target?.ok ? q.target.result.columns.map((c) => c.name) : undefined,
  };
}

export async function executeFlowRun(ctx: FlowRunContext): Promise<FlowRunResult> {
  const { flow } = ctx;
  const byName = new Map(ctx.checks.map((c) => [c.name, c]));
  const missing = flowCheckNames(flow).filter((n) => !byName.has(n));
  if (missing.length) return { statusReason: `Flow not evaluated: the run has no check ${missing.map((n) => JSON.stringify(n)).join(', ')}`, summary: null };

  const query = (connection: FlowConnection, check: SnapshotCheck, sql: string, windowTz: string | null | undefined) => {
    const connector = ctx.connectors[connection];
    if (!connector) return Promise.resolve<SideQuery>({ ok: false, error: `the monitor has no ${connection.toLowerCase()} connection`, durationMs: 0 });
    return querySide(sql, connector, {
      engine: ctx.engines[connection],
      windowTz,
      window: ctx.window,
      timezone: ctx.timezone,
      timeoutMs: ctx.timeoutsMs[connection],
      maxRows: ctx.maxRows,
      acquire: () => ctx.gate(connection, check.name),
    });
  };
  const failures: string[] = [];
  const keyMapConnection: FlowConnection = flow.keyMap.connection === 'bridge' ? 'BRIDGE' : flow.keyMap.connection === 'source' ? 'SOURCE' : 'TARGET';

  // 1. Translation tables (FH §3), on the bridge (else where the key map runs). Optional.
  const transforms: TransformContext = {};
  const translation = byName.get(TRANSLATION_CHECK);
  if (translation) {
    const where: FlowConnection = ctx.connectors.BRIDGE ? 'BRIDGE' : keyMapConnection;
    const q = await query(where, translation, translation.sourceSql, translation.sourceWindowTz);
    let outcome = rowsOutcome(translation, { source: q }, `${where.toLowerCase()}: `);
    if (q.ok) {
      try {
        transforms.maps = translationMaps(q.result);
      } catch (e) {
        outcome = errorOutcome(translation, null, (e as Error).message, measured(outcome));
      }
    }
    if (outcome.status === 'ERROR') failures.push(TRANSLATION_CHECK);
    await ctx.persistOutcome(outcome);
  }

  // 2. Key map: one query (the check's source SQL) on its connection.
  const kmCheck = byName.get(flow.keyMap.check)!;
  const kmQuery = await query(keyMapConnection, kmCheck, kmCheck.sourceSql, kmCheck.sourceWindowTz);
  let kmOutcome = rowsOutcome(kmCheck, { source: kmQuery }, `${keyMapConnection.toLowerCase()}: `);
  let keyMap: ReturnType<typeof keyMapRows> | null = null;
  if (kmQuery.ok) {
    try {
      keyMap = keyMapRows(kmQuery.result, flow, kmCheck.sourceWindowTz || ctx.timezone);
    } catch (e) {
      kmOutcome = errorOutcome(kmCheck, null, (e as Error).message, measured(kmOutcome));
    }
  }
  await ctx.persistOutcome(kmOutcome);
  if (!keyMap) return { statusReason: `Flow not evaluated: key map check "${kmCheck.name}" failed (${kmOutcome.errorMessage})`, summary: null };

  // 3. Every other check the flow needs, each side once.
  const results = new Map<string, Partial<Record<System, SideQuery>>>();
  const sidesOf = new Map<string, Set<System>>();
  const need = (check: string, systems: readonly System[]) => {
    const set = sidesOf.get(check) ?? new Set<System>();
    for (const s of systems) set.add(s);
    sidesOf.set(check, set);
  };
  const stageSystems = (s: FlowStage): System[] => (s.side === 'both' ? ['source', 'target'] : s.side === 'source_only' ? ['source'] : ['target']);
  for (const s of flow.stages) if (s.enabled && s.check) need(s.check, stageSystems(s));
  for (const e of flow.endings) if (e.kind === 'cancel') need(e.check!, ['source', 'target']);
  if (flow.corrections) need(flow.corrections.check, ['source', 'target']);
  sidesOf.delete(flow.keyMap.check);
  sidesOf.delete(TRANSLATION_CHECK);
  for (const [name, systems] of sidesOf) {
    const check = byName.get(name)!;
    const [s, t] = await Promise.all([
      systems.has('source') ? query('SOURCE', check, check.sourceSql, check.sourceWindowTz) : undefined,
      systems.has('target') ? query('TARGET', check, check.targetSql, check.targetWindowTz) : undefined,
    ]);
    results.set(name, { ...(s ? { source: s } : {}), ...(t ? { target: t } : {}) });
    if ((s && !s.ok) || (t && !t.ok)) failures.push(name);
  }

  // 4. Rows for the engine; a result without the expected columns fails its check.
  const prior = await loadPriorInstances(ctx.monitorId, flow, ctx.now);
  const byId = idIndex(keyMap.rows, prior);
  const rows: StageRow[] = [];
  const ending: EndingRow[] = [];
  const corrections: CorrectionRow[] = [];
  const columnProblems = new Map<string, string>();
  const tzOf = (check: SnapshotCheck, system: System) => (system === 'source' ? check.sourceWindowTz : check.targetWindowTz) || ctx.timezone;
  const read = (check: string, fn: (r: QueryResult, system: System, tz: string) => void) => {
    const q = results.get(check);
    if (!q) return;
    for (const system of ['source', 'target'] as const) {
      const r = q[system];
      if (!r?.ok) continue;
      try {
        fn(r.result, system, tzOf(byName.get(check)!, system));
      } catch (e) {
        if (!(e instanceof FlowRowsError)) throw e;
        columnProblems.set(check, e.message);
      }
    }
  };
  for (const s of flow.stages) if (s.enabled && s.check) read(s.check, (r, system, tz) => stageSystems(s).includes(system) && rows.push(...stageRows(r, flow, s, system, tz).rows));
  for (const e of flow.endings) if (e.kind === 'cancel') read(e.check!, (r, system, tz) => ending.push(...endingRows(r, flow, { name: e.name, check: e.check!, time: e.time! }, system, tz).rows));
  if (flow.corrections) read(flow.corrections.check, (r, system, tz) => corrections.push(...correctionRows(r, flow, system, tz).rows));

  // 5. Value comparison of `compare: true` stages, keyed by flow key (+ line key), and each check's result.
  const valueTiers: Record<string, Record<string, 'EXPECTED' | 'REVIEW' | 'EXTREME'>> = {};
  const compared = new Set<string>();
  for (const s of flow.stages) {
    const check = s.check ? byName.get(s.check) : undefined;
    const q = s.check ? results.get(s.check) : undefined;
    if (!check || !q || !s.enabled || !s.compare || s.side !== 'both' || compared.has(check.name) || columnProblems.has(check.name)) continue;
    if (!q.source?.ok || !q.target?.ok) continue;
    compared.add(check.name);
    let outcome: CheckOutcome;
    try {
      const src = rekey(q.source.result, flow, 'source', byId.source, null);
      const tgt = rekey(q.target.result, flow, 'target', byId.target, null);
      const both = new Set([...keysOf(src)].filter((k) => keysOf(tgt).has(k)));
      const keep = (r: ResultLike): ResultLike => ({ columns: r.columns, rows: r.rows.filter((row) => both.has(String(row[0]))) });
      const r = compareResults(keep(src), keep(tgt), {
        keyColumns: [FLOW_KEY_COLUMN, ...(s.lineKey ? [s.lineKey] : [])],
        ignoreColumns: [...check.ignoreColumns, s.time!],
        tolerance: check.tolerance,
        caseInsensitive: check.caseInsensitive,
        trim: check.trim,
        maxDefects: Number.MAX_SAFE_INTEGER,
      });
      if (r.status === 'ERROR') outcome = errorOutcome(check, null, r.errorMessage);
      else {
        const c = classifyAndCap(check.name, r.defects, r.defectCount, ctx.ruleSet, ctx.maxDefects, r.stats, transforms);
        valueTiersOf(c.all, s.id, valueTiers);
        outcome = {
          ...rowsOutcome(check, q),
          status: r.status,
          defectCount: r.defectCount,
          defects: c.defects,
          defectSummary: r.defectSummary,
          tierCounts: c.tierCounts,
          rowsCompared: r.stats.rowsCompared,
          rowsIdentical: r.stats.rowsIdentical,
          matchStats: c.matchStats,
        };
      }
    } catch (e) {
      outcome = errorOutcome(check, null, `Comparison failed: ${(e as Error).message}`, measured(rowsOutcome(check, q)));
    }
    if (outcome.status === 'ERROR') failures.push(check.name);
    await ctx.persistOutcome(outcome);
  }
  for (const [name, q] of results) {
    if (compared.has(name)) continue;
    const problem = columnProblems.get(name);
    const outcome = problem ? errorOutcome(byName.get(name)!, null, problem, measured(rowsOutcome(byName.get(name)!, q))) : rowsOutcome(byName.get(name)!, q);
    if (problem) failures.push(name);
    await ctx.persistOutcome(outcome);
  }

  // 6. Checks of the query set the flow does not use: ordinary paired checks over the flow's window.
  const used = new Set([...flowCheckNames(flow), TRANSLATION_CHECK]);
  for (const check of ctx.checks.filter((c) => !used.has(c.name))) {
    if (!ctx.connectors.SOURCE || !ctx.connectors.TARGET) continue;
    await ctx.persistOutcome(
      await runCheck(check, ctx.connectors.SOURCE, ctx.connectors.TARGET, {
        sourceTimeoutMs: ctx.timeoutsMs.SOURCE,
        targetTimeoutMs: ctx.timeoutsMs.TARGET,
        maxRows: ctx.maxRows,
        maxDefects: ctx.maxDefects,
        ruleSet: ctx.ruleSet,
        window: ctx.window,
        timezone: ctx.timezone,
        sourceEngine: ctx.engines.SOURCE,
        targetEngine: ctx.engines.TARGET,
        gate: async (side, name) => {
          const lease = await ctx.gate(side, name);
          return { release: async () => void (await lease.release()) };
        },
      }),
    );
  }

  const unique = [...new Set(failures)];
  if (unique.length) return { statusReason: `Flow not evaluated: check${unique.length === 1 ? '' : 's'} ${unique.map((n) => JSON.stringify(n)).join(', ')} failed`, summary: null };

  // 7. The engine at the run's clock time, then persistence (instances, stage events, transitions, stats).
  const output: FlowOutput = evaluateFlow({ flow, now: ctx.now, keyMap: keyMap.rows, rows, endingRows: ending, corrections, prior, valueTiers });
  const summary = await persistFlowEvaluation({
    runId: ctx.runId,
    projectId: ctx.projectId,
    monitorId: ctx.monitorId,
    buId: ctx.buId,
    label: ctx.label,
    flow,
    flowVersion: ctx.flowVersion,
    now: ctx.now,
    output,
    prior,
    skipped: keyMap.skipped,
  });
  ctx.log.info({ instances: summary.instances, transitions: summary.transitions, unmapped: summary.unmapped }, 'flow evaluated');
  return { statusReason: null, summary };
}

export type { PriorInstance };
