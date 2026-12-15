/**
 * Query results → flow engine input (SPEC_FLOW_HEALTH §2.3, §3, §4.1). Pure: no I/O. The run pipeline
 * (src/lib/runs/flow-run.ts) runs the queries and hands the results here.
 *
 * Column names come from the flow definition (key map fields, stage `time`, `line_key`, `totals`) and are
 * matched case-insensitively, because engines fold unquoted aliases differently (Oracle and Snowflake
 * upper-case them). Timestamps without an offset are read as wall-clock time in the side's time zone.
 */
import { normalizeValue } from '../compare/normalize';
import { instantOfTimestamp } from '../windows';
import type { AttributeValue, FlowDefinition, FlowStage } from './types';
import type { CorrectionRow, EndingRow, KeyMapRow, PriorInstance, StageRow, System } from './engine';

/** The rows of a query result (a connector's QueryResult satisfies it). */
export interface ResultLike {
  columns: { name: string }[];
  rows: unknown[][];
}

/** Column that replaces each system's own id before comparison (FH §3). */
export const FLOW_KEY_COLUMN = 'flow_key';

/** The `id_translation` check's columns (DVT's contract for the translation table, FH §3). */
export const TRANSLATION_COLUMNS = ['map', 'source_value', 'target_value'] as const;

export class FlowRowsError extends Error {}

export function columnIndex(result: ResultLike, name: string): number {
  const lower = name.toLowerCase();
  return result.columns.findIndex((c) => c.name.toLowerCase() === lower);
}

function requireColumn(result: ResultLike, name: string, what: string): number {
  const i = columnIndex(result, name);
  if (i < 0) throw new FlowRowsError(`${what}: no column "${name}" in the result (columns: ${result.columns.map((c) => c.name).join(', ') || 'none'})`);
  return i;
}

/**
 * A value as plain text (ids keep leading zeros: "007" ≠ "7"); dates as ISO instants, bytes as hex,
 * trimmed; empty is null.
 */
export function textOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const t = typeof v === 'string' ? v.trim() : v instanceof Date || v instanceof Uint8Array || typeof v === 'object' ? normalizeValue(v, { trim: true, caseInsensitive: false }).text : String(v);
  return t === '' ? null : t;
}

/** A timestamp value as an instant: Date objects are exact; zone-less text is wall clock in `tz`. */
export function instantOf(v: unknown, tz: string): Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  return instantOfTimestamp(String(v), tz);
}

export interface Parsed<T> {
  rows: T[];
  /** Rows skipped, with why (no key, unreadable time, duplicate key). */
  skipped: { reason: string; count: number }[];
}

function skipCounter() {
  const counts = new Map<string, number>();
  return {
    add: (reason: string) => counts.set(reason, (counts.get(reason) ?? 0) + 1),
    list: () => [...counts].map(([reason, count]) => ({ reason, count })),
  };
}

/** The key map check's rows (FH §2.3). The first row of a duplicated flow key wins. */
export function keyMapRows(result: ResultLike, flow: FlowDefinition, tz: string): Parsed<KeyMapRow> {
  const km = flow.keyMap;
  const what = `Key map check "${km.check}"`;
  const iKey = requireColumn(result, km.key, what);
  const iSource = requireColumn(result, km.sourceId, what);
  const iTarget = requireColumn(result, km.targetId, what);
  const iStart = requireColumn(result, km.startedAt, what);
  const iAttrs = km.attributes.map((a) => [a, requireColumn(result, a, what)] as const);
  const skip = skipCounter();
  const seen = new Set<string>();
  const rows: KeyMapRow[] = [];
  for (const r of result.rows) {
    const key = textOf(r[iKey]);
    if (key === null) {
      skip.add(`no ${km.key}`);
      continue;
    }
    if (seen.has(key)) {
      skip.add(`duplicate ${km.key}`);
      continue;
    }
    const startedAt = instantOf(r[iStart], tz);
    if (!startedAt) {
      skip.add(`unreadable ${km.startedAt}`);
      continue;
    }
    seen.add(key);
    const attributes: Record<string, AttributeValue> = {};
    for (const [a, i] of iAttrs) attributes[a] = textOf(r[i]);
    rows.push({ key, sourceId: textOf(r[iSource]), targetId: textOf(r[iTarget]), startedAt, attributes });
  }
  return { rows, skipped: skip.list() };
}

/** The id column of a system: `key_map.source_id` on the source, `key_map.target_id` on the target (§2.4). */
export function idColumn(flow: FlowDefinition, system: System): string {
  return system === 'source' ? flow.keyMap.sourceId : flow.keyMap.targetId;
}

/** One side of a stage check (§2.4). Rows without an id are skipped; a missing time takes the run time later. */
export function stageRows(result: ResultLike, flow: FlowDefinition, stage: FlowStage, system: System, tz: string): Parsed<StageRow> {
  const what = `Stage "${stage.id}" check "${stage.check}" (${system})`;
  const iId = requireColumn(result, idColumn(flow, system), what);
  const iTime = requireColumn(result, stage.time!, what);
  const iLine = stage.lineKey ? requireColumn(result, stage.lineKey, what) : -1;
  const iTotals = stage.totals.map((t) => [t, requireColumn(result, t, what)] as const);
  const skip = skipCounter();
  const rows: StageRow[] = [];
  for (const r of result.rows) {
    const id = textOf(r[iId]);
    if (id === null) {
      skip.add(`no ${idColumn(flow, system)}`);
      continue;
    }
    const row: StageRow = { system, stageId: stage.id, id, time: instantOf(r[iTime], tz) };
    if (iLine >= 0) row.lineKey = textOf(r[iLine]);
    if (iTotals.length) row.totals = Object.fromEntries(iTotals.map(([t, i]) => [t, textOf(r[i])]));
    rows.push(row);
  }
  return { rows, skipped: skip.list() };
}

function timedRows(result: ResultLike, flow: FlowDefinition, system: System, timeColumn: string, what: string, tz: string) {
  const iId = requireColumn(result, idColumn(flow, system), what);
  const iTime = requireColumn(result, timeColumn, what);
  const skip = skipCounter();
  const rows: { id: string; time: Date }[] = [];
  for (const r of result.rows) {
    const id = textOf(r[iId]);
    const time = instantOf(r[iTime], tz);
    if (id === null) skip.add(`no ${idColumn(flow, system)}`);
    else if (!time) skip.add(`unreadable ${timeColumn}`);
    else rows.push({ id, time });
  }
  return { rows, skipped: skip.list() };
}

/** A cancellation-type ending's check, one side (§2.2). */
export function endingRows(result: ResultLike, flow: FlowDefinition, ending: { name: string; check: string; time: string }, system: System, tz: string): Parsed<EndingRow> {
  const r = timedRows(result, flow, system, ending.time, `Ending "${ending.name}" check "${ending.check}" (${system})`, tz);
  return { rows: r.rows.map((x) => ({ system, ending: ending.name, ...x })), skipped: r.skipped };
}

/** The corrections check, one side (§2.2). */
export function correctionRows(result: ResultLike, flow: FlowDefinition, system: System, tz: string): Parsed<CorrectionRow> {
  const c = flow.corrections!;
  const r = timedRows(result, flow, system, c.time, `Corrections check "${c.check}" (${system})`, tz);
  return { rows: r.rows.map((x) => ({ system, ...x })), skipped: r.skipped };
}

/** The `id_translation` check → `{ map name → (source value → target value) }` for the `map` transform. */
export function translationMaps(result: ResultLike): Record<string, Map<string, string>> {
  const [iMap, iSource, iTarget] = TRANSLATION_COLUMNS.map((c) => requireColumn(result, c, 'Check "id_translation"'));
  const maps: Record<string, Map<string, string>> = {};
  for (const r of result.rows) {
    const name = textOf(r[iMap!]);
    const s = textOf(r[iSource!]);
    const t = textOf(r[iTarget!]);
    if (name === null || s === null || t === null) continue;
    (maps[name] ??= new Map()).set(s, t);
  }
  return maps;
}

/** Each system's own id → flow key, from this run's key map and the stored instances. */
export function idIndex(keyMap: readonly KeyMapRow[], prior: readonly Pick<PriorInstance, 'flowKey' | 'sourceId' | 'targetId'>[]): Record<System, Map<string, string>> {
  const out: Record<System, Map<string, string>> = { source: new Map(), target: new Map() };
  for (const p of prior) {
    if (p.sourceId) out.source.set(p.sourceId, p.flowKey);
    if (p.targetId) out.target.set(p.targetId, p.flowKey);
  }
  for (const r of keyMap) {
    if (r.sourceId) out.source.set(r.sourceId, r.key);
    if (r.targetId) out.target.set(r.targetId, r.key);
  }
  return out;
}

/**
 * One side of a `compare: true` stage, re-keyed for `compare()` (§3): the system's id column becomes
 * `flow_key` (first column). Rows whose id has no flow key, or whose flow key is not in `keep`, are dropped:
 * a stage present in only one system is a progression problem for the engine, not a value difference.
 */
export function rekey(result: ResultLike, flow: FlowDefinition, system: System, byId: ReadonlyMap<string, string>, keep: ReadonlySet<string> | null): ResultLike {
  const iId = requireColumn(result, idColumn(flow, system), `Re-keying (${system})`);
  const rest = result.columns.map((_, i) => i).filter((i) => i !== iId && result.columns[i]!.name.toLowerCase() !== FLOW_KEY_COLUMN);
  const rows: unknown[][] = [];
  for (const r of result.rows) {
    const id = textOf(r[iId]);
    const key = id === null ? undefined : byId.get(id);
    if (key === undefined || (keep && !keep.has(key))) continue;
    rows.push([key, ...rest.map((i) => r[i])]);
  }
  return { columns: [{ name: FLOW_KEY_COLUMN }, ...rest.map((i) => result.columns[i]!)], rows };
}

/** Flow keys present in a re-keyed result. */
export function keysOf(result: ResultLike): Set<string> {
  return new Set(result.rows.map((r) => String(r[0])));
}

type ValueTier = 'EXPECTED' | 'REVIEW' | 'EXTREME';
const RANK: Record<ValueTier, number> = { EXPECTED: 1, REVIEW: 2, EXTREME: 3 };

/**
 * Worst value tier per flow key for one stage, from its classified differences. Only VALUE_MISMATCH counts:
 * lines present in one system only are the engine's count / totals problems (D-139).
 */
export function valueTiersOf(defects: readonly { type: string; key: Record<string, string | null> | null; tier: ValueTier }[], stageId: string, into: Record<string, Record<string, ValueTier>> = {}): Record<string, Record<string, ValueTier>> {
  for (const d of defects) {
    if (d.type !== 'VALUE_MISMATCH') continue;
    const key = d.key?.[FLOW_KEY_COLUMN];
    if (!key) continue;
    const forKey = (into[key] ??= {});
    const was = forKey[stageId];
    if (!was || RANK[d.tier] > RANK[was]) forKey[stageId] = d.tier;
  }
  return into;
}
