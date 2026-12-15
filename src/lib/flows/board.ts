/**
 * Flow board helpers (SPEC_FLOW_HEALTH §7): funnel and trend from stored run results. Pure and
 * clock-injected like the engine: the caller passes `now` and the time zone.
 */
import type { FlowStatus, System } from './engine';
import type { FlowDefinition, StageSide } from './types';

export interface StatRow {
  stageId: string;
  system: string;
  done: number;
  pending: number;
  missing: number;
  waiting: number;
  na: number;
}
export type StateCounts = Pick<StatRow, 'done' | 'pending' | 'missing' | 'waiting' | 'na'>;

export interface FunnelStage {
  stageId: string;
  label: string;
  side: StageSide;
  /** Null when the stage is not tracked in that system (`source_only` / `target_only`). */
  source: StateCounts | null;
  target: StateCounts | null;
}

const ZERO: StateCounts = { done: 0, pending: 0, missing: 0, waiting: 0, na: 0 };
const add = (a: StateCounts, b: StateCounts): StateCounts => ({
  done: a.done + b.done,
  pending: a.pending + b.pending,
  missing: a.missing + b.missing,
  waiting: a.waiting + b.waiting,
  na: a.na + b.na,
});

/** One bar pair per enabled stage, in the flow's order; stats of several monitors (their latest runs) are summed. */
export function funnelOf(flow: Pick<FlowDefinition, 'stages'>, stats: readonly StatRow[]): FunnelStage[] {
  return flow.stages
    .filter((s) => s.enabled)
    .map((s) => {
      const sum = (system: System): StateCounts | null => {
        if ((system === 'source' && s.side === 'target_only') || (system === 'target' && s.side === 'source_only')) return null;
        return stats.filter((r) => r.stageId === s.id && r.system === system).reduce<StateCounts>((acc, r) => add(acc, r), ZERO);
      };
      return { stageId: s.id, label: s.label, side: s.side, source: sum('source'), target: sum('target') };
    });
}

export const TREND_STATUSES = ['BROKEN', 'DIVERGED', 'DELAYED', 'HEALTHY', 'COMPLETED', 'CANCELLED'] as const satisfies readonly FlowStatus[];

export interface TrendRun {
  monitorId: string;
  /** The engine's clock for that run (window end). */
  evaluatedAt: Date;
  byStatus: Partial<Record<string, number>>;
}
export interface TrendDay {
  /** YYYY-MM-DD in the project's time zone. */
  day: string;
  /** False when no run evaluated the flow that day. */
  hasData: boolean;
  counts: Record<(typeof TREND_STATUSES)[number], number>;
}

/**
 * Statuses per day (FH §7): for each calendar day in `tz`, the last run of each monitor that day gives the
 * statuses of the orders it tracked at that point; monitors are summed. Days are `days` long, ending today.
 */
export function trendByDay(runs: readonly TrendRun[], now: Date, tz: string, days = 30, dayOf: (d: Date, tz: string) => string = isoDay): TrendDay[] {
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) keys.push(dayOf(new Date(now.getTime() - i * 86_400_000), tz));
  const wanted = new Set(keys);
  const last = new Map<string, TrendRun>(); // day|monitor → latest run
  for (const r of runs) {
    const day = dayOf(r.evaluatedAt, tz);
    if (!wanted.has(day)) continue;
    const k = `${day}|${r.monitorId}`;
    const prev = last.get(k);
    if (!prev || prev.evaluatedAt < r.evaluatedAt) last.set(k, r);
  }
  return [...new Set(keys)].map((day) => {
    const counts = Object.fromEntries(TREND_STATUSES.map((s) => [s, 0])) as TrendDay['counts'];
    let hasData = false;
    for (const [k, r] of last) {
      if (!k.startsWith(`${day}|`)) continue;
      hasData = true;
      for (const s of TREND_STATUSES) counts[s] += r.byStatus[s] ?? 0;
    }
    return { day, hasData, counts };
  });
}

/** YYYY-MM-DD of `d` in `tz`. */
export function isoDay(d: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
