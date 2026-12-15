/**
 * Readiness (SPEC_FLOW_HEALTH §6.2). Pure and clock-injected: the caller passes `now`; same input, same result.
 *
 * The project's criteria (YAML) are evaluated over a flow's orders: one group for all orders, then one per
 * value of the `by` attributes (e.g. region). Counts pass when at most their limit; the completion rate
 * (completed or cancelled ÷ ended in the window) passes at or above its `gte`, and not at all when no order
 * ended in the window (no evidence, D-141). The daily trend replays the stored transitions by the engine's
 * clock; overdue triage has no history, so its trend is empty.
 */
import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Node } from 'yaml';
import { wallClock, zonedMidnight } from '../windows';
import type { FlowStatus, Tier } from './engine';

export const READINESS_CRITERIA = ['broken_open', 'diverged_open', 'delayed_open', 'extreme_open', 'review_overdue', 'completed_rate_pct'] as const;
export type CriterionId = (typeof READINESS_CRITERIA)[number];

export type Criterion = { id: Exclude<CriterionId, 'completed_rate_pct'>; max: number } | { id: 'completed_rate_pct'; gte: number };

export interface ReadinessConfig {
  windowDays: number;
  criteria: Criterion[];
  by: string[];
}

export const DEFAULT_READINESS_YAML = `readiness:
  window_days: 7          # completion rate and trend look back this many days
  criteria:
    - broken_open: 0      # open Broken orders, at most
    - extreme_open: 0     # open orders with an Extreme problem, at most
    - review_overdue: 0   # triage items past their due date, at most
    - completed_rate_pct: { gte: 98 }   # completed or cancelled, of the orders that ended
  by: []                  # key map attributes to evaluate per value, e.g. [region]
`;

export interface ReadinessIssue {
  message: string;
  line?: number;
}
export type ReadinessParse = { ok: true; config: ReadinessConfig } | { ok: false; errors: ReadinessIssue[] };

const COUNT_IDS = new Set<string>(READINESS_CRITERIA.filter((c) => c !== 'completed_rate_pct'));

export function parseReadiness(text: string): ReadinessParse {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, prettyErrors: false });
  const lineOf = (n: Node | null | undefined) => (n?.range ? lc.linePos(n.range[0]).line : undefined);
  if (doc.errors.length) return { ok: false, errors: doc.errors.map((e) => ({ message: `YAML: ${e.message.split('\n')[0]}`, line: e.linePos?.[0]?.line })) };
  const errors: ReadinessIssue[] = [];
  const root = doc.contents;
  const r = isMap(root) ? (root.get('readiness', true) as Node | undefined) : undefined;
  if (!isMap(r)) return { ok: false, errors: [{ message: 'Start with "readiness:" and its criteria', line: lineOf(root as Node) }] };

  let windowDays = 7;
  const w = r.get('window_days', true) as Node | undefined;
  if (w !== undefined) {
    const v = isScalar(w) ? w.value : null;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 90) errors.push({ message: 'window_days must be a whole number from 1 to 90', line: lineOf(w) });
    else windowDays = v;
  }

  const criteria: Criterion[] = [];
  const list = r.get('criteria', true) as Node | undefined;
  if (!isSeq(list) || list.items.length === 0) errors.push({ message: 'criteria needs at least one item, like "- broken_open: 0"', line: lineOf(list ?? r) });
  else {
    for (const item of list.items as Node[]) {
      if (!isMap(item) || item.items.length !== 1) {
        errors.push({ message: 'Each criterion names one measure, like "- broken_open: 0"', line: lineOf(item) });
        continue;
      }
      const pair = item.items[0]!;
      const id = isScalar(pair.key) ? String(pair.key.value) : '';
      const value = pair.value as Node | null;
      const line = lineOf(item);
      if (COUNT_IDS.has(id)) {
        const v = isScalar(value) ? value.value : null;
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) errors.push({ message: `${id} must be a whole number, 0 or more`, line });
        else criteria.push({ id: id as Exclude<CriterionId, 'completed_rate_pct'>, max: v });
      } else if (id === 'completed_rate_pct') {
        const v = isScalar(value) ? value.value : isMap(value) && value.items.length === 1 && isScalar(value.items[0]!.key) && value.items[0]!.key.value === 'gte' && isScalar(value.items[0]!.value) ? value.items[0]!.value.value : null;
        if (typeof v !== 'number' || v < 0 || v > 100) errors.push({ message: 'completed_rate_pct needs { gte: n } with n from 0 to 100', line });
        else criteria.push({ id: 'completed_rate_pct', gte: v });
      } else errors.push({ message: `Unknown criterion "${id}" (known: ${READINESS_CRITERIA.join(', ')})`, line });
    }
  }

  let by: string[] = [];
  const b = r.get('by', true) as Node | undefined;
  if (b !== undefined && b !== null) {
    const raw = isSeq(b) ? (b.items as Node[]).map((x) => (isScalar(x) ? x.value : null)) : isScalar(b) ? (b.value === null ? [] : [b.value]) : [null];
    if (raw.some((x) => typeof x !== 'string' || !x) || raw.length > 3) errors.push({ message: 'by lists up to 3 key map attribute names, like [region]', line: lineOf(b) });
    else by = raw as string[];
  }
  return errors.length ? { ok: false, errors } : { ok: true, config: { windowDays, criteria, by } };
}

/** `by` attributes the flow's key map does not return. */
export function readinessWarnings(config: ReadinessConfig, flowAttributes: readonly string[]): string[] {
  return config.by.filter((a) => !flowAttributes.includes(a)).map((a) => `"${a}" is not an attribute of the flow's key map, so every order is in "${NOT_SET}"`);
}

// ── evaluation ───────────────────────────────────────────────────────────────

export const NOT_SET = '(not set)';
export const ALL_ORDERS = 'All orders';
const OPEN_TRIAGE = new Set(['OPEN', 'INVESTIGATING', 'FIX_IN_PROGRESS']);
const BLOCKING_KEPT = 25;
const DAY = 86_400_000;

export interface ReadinessOrder {
  id: string;
  flowKey: string;
  status: FlowStatus;
  tier: Tier;
  startedAt: Date;
  closedAt: Date | null;
  attributes: Record<string, unknown> | null;
  triage: { status: string; dueAt: Date | null } | null;
}
export interface ReadinessTransition {
  instanceId: string;
  /** Engine clock of the run that made the change. */
  at: Date;
  toStatus: FlowStatus;
  toTier: Tier;
}

export interface CriterionResult {
  id: CriterionId;
  max?: number;
  gte?: number;
  /** Count, or percentage rounded to 0.1; null when there is nothing to measure (rate without ended orders). */
  value: number | null;
  pass: boolean;
  blocking: { id: string; flowKey: string }[];
  blockingCount: number;
  trend: { day: string; value: number | null }[];
}
export interface ReadinessGroup {
  key: Record<string, string>;
  label: string;
  orders: number;
  pass: boolean;
  criteria: CriterionResult[];
}
export interface ReadinessResult {
  windowStart: Date;
  windowEnd: Date;
  pass: boolean;
  groups: ReadinessGroup[];
}

const isOpen = (o: { closedAt: Date | null }, t: number) => o.closedAt === null || o.closedAt.getTime() > t;
const ended = (s: FlowStatus) => s === 'COMPLETED' || s === 'CANCELLED';
const rate = (good: number, all: number) => (all ? Math.round((good / all) * 1000) / 10 : null);

/** The orders a count criterion holds against, at the current state. */
function blockingNow(id: CriterionId, orders: readonly ReadinessOrder[], now: number, windowStart: number): ReadinessOrder[] {
  switch (id) {
    case 'broken_open':
      return orders.filter((o) => isOpen(o, now) && o.status === 'BROKEN');
    case 'diverged_open':
      return orders.filter((o) => isOpen(o, now) && o.status === 'DIVERGED');
    case 'delayed_open':
      return orders.filter((o) => isOpen(o, now) && o.status === 'DELAYED');
    case 'extreme_open':
      return orders.filter((o) => isOpen(o, now) && o.tier === 'EXTREME');
    case 'review_overdue':
      return orders.filter((o) => o.triage && OPEN_TRIAGE.has(o.triage.status) && o.triage.dueAt !== null && o.triage.dueAt.getTime() < now);
    case 'completed_rate_pct':
      return orders.filter((o) => o.closedAt && o.closedAt.getTime() >= windowStart && o.closedAt.getTime() <= now && !ended(o.status));
  }
}

function days(windowStart: Date, now: Date, tz: string): { day: string; end: number }[] {
  const out: { day: string; end: number }[] = [];
  const w = wallClock(windowStart, tz);
  let cursor = Date.UTC(w.y, w.mo - 1, w.d);
  for (let i = 0; i < 100; i++) {
    const d = new Date(cursor);
    const start = zonedMidnight(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), tz).getTime();
    if (start > now.getTime()) break;
    const next = new Date(cursor + DAY);
    const end = Math.min(zonedMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), tz).getTime(), now.getTime());
    out.push({ day: d.toISOString().slice(0, 10), end });
    cursor += DAY;
  }
  return out;
}

export function evaluateReadiness(x: { config: ReadinessConfig; orders: readonly ReadinessOrder[]; transitions: readonly ReadinessTransition[]; now: Date; timezone: string }): ReadinessResult {
  const { config, now } = x;
  const nowMs = now.getTime();
  const windowStart = new Date(nowMs - config.windowDays * DAY);
  const history = new Map<string, ReadinessTransition[]>();
  for (const t of [...x.transitions].sort((a, b) => a.at.getTime() - b.at.getTime())) (history.get(t.instanceId) ?? history.set(t.instanceId, []).get(t.instanceId)!).push(t);
  const stateAt = (o: ReadinessOrder, t: number) => {
    let last: ReadinessTransition | null = null;
    for (const h of history.get(o.id) ?? []) if (h.at.getTime() <= t) last = h;
    return last;
  };
  const dayList = days(windowStart, now, x.timezone);

  // Groups: all orders, then each combination of the `by` attributes.
  const labelOf = (o: ReadinessOrder) => config.by.map((a) => {
    const v = o.attributes?.[a];
    return v === undefined || v === null || v === '' ? NOT_SET : String(v);
  });
  const groups = new Map<string, { key: Record<string, string>; orders: ReadinessOrder[] }>();
  groups.set(ALL_ORDERS, { key: {}, orders: [...x.orders] });
  if (config.by.length) {
    for (const o of x.orders) {
      const values = labelOf(o);
      const label = values.join(' · ');
      const g = groups.get(label) ?? groups.set(label, { key: Object.fromEntries(config.by.map((a, i) => [a, values[i]!])), orders: [] }).get(label)!;
      g.orders.push(o);
    }
  }
  const labels = [ALL_ORDERS, ...[...groups.keys()].filter((l) => l !== ALL_ORDERS).sort()];

  const result: ReadinessGroup[] = labels.map((label) => {
    const g = groups.get(label)!;
    const criteria = config.criteria.map((c): CriterionResult => {
      const blocking = blockingNow(c.id, g.orders, nowMs, windowStart.getTime());
      let value: number | null;
      let pass: boolean;
      if (c.id === 'completed_rate_pct') {
        const endedInWindow = g.orders.filter((o) => o.closedAt && o.closedAt.getTime() >= windowStart.getTime() && o.closedAt.getTime() <= nowMs);
        value = rate(endedInWindow.length - blocking.length, endedInWindow.length);
        pass = value !== null && value >= c.gte;
      } else {
        value = blocking.length;
        pass = value <= c.max;
      }
      const trend = dayList.map(({ day, end }) => {
        if (c.id === 'review_overdue') return { day, value: null };
        const seen = g.orders.map((o) => ({ o, s: stateAt(o, end) })).filter((v) => v.s !== null);
        if (c.id === 'completed_rate_pct') {
          const inWin = seen.filter(({ o }) => o.closedAt && o.closedAt.getTime() <= end && o.closedAt.getTime() >= end - config.windowDays * DAY);
          return { day, value: rate(inWin.filter(({ s }) => ended(s!.toStatus)).length, inWin.length) };
        }
        const open = seen.filter(({ o }) => isOpen(o, end));
        const want: Record<string, (s: ReadinessTransition) => boolean> = {
          broken_open: (s) => s.toStatus === 'BROKEN',
          diverged_open: (s) => s.toStatus === 'DIVERGED',
          delayed_open: (s) => s.toStatus === 'DELAYED',
          extreme_open: (s) => s.toTier === 'EXTREME',
        };
        return { day, value: open.filter(({ s }) => want[c.id]!(s!)).length };
      });
      return {
        id: c.id,
        ...('max' in c ? { max: c.max } : { gte: c.gte }),
        value,
        pass,
        blocking: blocking.slice(0, BLOCKING_KEPT).map((o) => ({ id: o.id, flowKey: o.flowKey })),
        blockingCount: blocking.length,
        trend,
      };
    });
    return { key: g.key, label, orders: g.orders.length, pass: criteria.every((c) => c.pass), criteria };
  });
  return { windowStart, windowEnd: now, pass: result.every((g) => g.pass), groups: result };
}
