/**
 * The flow engine (SPEC_FLOW_HEALTH §4): turns one run's key map and stage rows into tracked flow instances
 * with stage states, problems, a status, a tier and a transition when anything changed.
 *
 * Pure and clock-injected (CLAUDE.md): no I/O, and the caller passes `now`. The same input always gives the
 * same output (FH §11), so a run can be re-evaluated safely.
 */
import Decimal from 'decimal.js';
import { evaluateHealth, worstTier, type Facet, type HealthEvent, type StageState } from './health';
import type { AttributeValue, FlowDefinition, FlowStage } from './types';

export type System = 'source' | 'target';
export type Tier = 'MATCH' | 'EXPECTED' | 'REVIEW' | 'EXTREME';
export type FlowStatus = 'HEALTHY' | 'DELAYED' | 'DIVERGED' | 'BROKEN' | 'COMPLETED' | 'CANCELLED';
export type { StageState };

const SYSTEMS: readonly System[] = ['source', 'target'];
const MINUTE = 60_000;

/** One row of the key map check: the flow key, each system's own id, the start time, attributes. */
export interface KeyMapRow {
  key: string;
  sourceId: string | null;
  targetId: string | null;
  startedAt: Date;
  attributes?: Record<string, AttributeValue>;
}

/** One row of a stage check on one system, identified by that system's own id. */
export interface StageRow {
  system: System;
  stageId: string;
  id: string;
  time: Date | null;
  lineKey?: string | null;
  totals?: Record<string, string | null>;
}

export interface EndingRow {
  system: System;
  ending: string;
  id: string;
  time: Date;
}

export interface CorrectionRow {
  system: System;
  id: string;
  time: Date;
}

export interface PriorStage {
  stageId: string;
  system: System;
  state: StageState;
  firstAt: Date | null;
  latestAt: Date | null;
  occurrences: number;
  totals: Record<string, string> | null;
}

/** What earlier runs stored for an instance. */
export interface PriorInstance {
  flowKey: string;
  sourceId: string | null;
  targetId: string | null;
  attributes: Record<string, AttributeValue> | null;
  startedAt: Date;
  status: FlowStatus;
  tier: Tier;
  endingSource: string | null;
  endingTarget: string | null;
  closedAt: Date | null;
  reopenedAt: Date | null;
  stages: PriorStage[];
  /** Signatures (`problemSignature`) of problems accepted in triage: they count as Expected (FH §6.1). */
  accepted?: readonly string[];
}

export interface FlowInput {
  flow: FlowDefinition;
  now: Date;
  keyMap: readonly KeyMapRow[];
  rows: readonly StageRow[];
  endingRows?: readonly EndingRow[];
  corrections?: readonly CorrectionRow[];
  prior?: readonly PriorInstance[];
  /** Worst comparison tier per flow key and stage (`compare: true` stages), from the monitor's rule set. */
  valueTiers?: Readonly<Record<string, Readonly<Record<string, Tier>>>>;
}

export interface Problem {
  /** Stage id, `ending:<name>` for an ending, or null for the whole instance (timeout, ended differently). */
  stageId: string | null;
  /** The system at fault, or null when it concerns both. */
  system: System | null;
  /** Health rule name; null for a default tier or a timeout. */
  rule: string | null;
  facet: Facet | 'timeout';
  tier: 'REVIEW' | 'EXTREME';
  kind: 'progression' | 'value';
  detail: string;
  /** Accepted in triage: kept for the record, counted as Expected (never set on a timeout). */
  accepted?: true;
}

export interface StageEvent {
  stageId: string;
  system: System;
  state: StageState;
  firstAt: Date | null;
  latestAt: Date | null;
  occurrences: number;
  totals: Record<string, string> | null;
  overdue: boolean;
  outOfOrder: boolean;
  /** When the stage is due in this system (predecessor time + within); null without a limit. */
  dueAt: Date | null;
  worstValueTier: Tier | null;
  problems: Problem[];
}

export interface Transition {
  fromStatus: FlowStatus | null;
  toStatus: FlowStatus;
  fromTier: Tier | null;
  toTier: Tier;
  reason: string;
}

export interface InstanceResult {
  flowKey: string;
  sourceId: string | null;
  targetId: string | null;
  attributes: Record<string, AttributeValue> | null;
  startedAt: Date;
  status: FlowStatus;
  tier: Tier;
  endingSource: string | null;
  endingTarget: string | null;
  closedAt: Date | null;
  reopenedAt: Date | null;
  events: StageEvent[];
  problems: Problem[];
  isNew: boolean;
  /** Set whenever status, tier, closing or reopening changed: the caller writes it as a FlowTransition. */
  transition: Transition | null;
}

export interface UnmappedRow {
  system: System;
  stageId: string;
  id: string;
  /** From the health rules (`unmapped: true`), Review when none matches. Null when a rule made it Expected. */
  tier: 'REVIEW' | 'EXTREME' | null;
  rule: string | null;
}

export interface StageStat {
  stageId: string;
  system: System;
  done: number;
  pending: number;
  missing: number;
  waiting: number;
  na: number;
}

export interface FlowOutput {
  instances: InstanceResult[];
  unmapped: UnmappedRow[];
  stats: StageStat[];
}

// ─────────────────────────────────────────────────────────────────────────────

/** Attribute equality for `applies_to`: YAML `true` matches "true", "1", "t", "y", "yes" from a database, and so on. */
export function attributeMatches(actual: AttributeValue | undefined, wanted: AttributeValue): boolean {
  const norm = (v: AttributeValue | undefined): string => {
    if (v === null || v === undefined || v === '') return '';
    const s = String(v).trim().toLowerCase();
    if (['true', '1', 't', 'y', 'yes'].includes(s)) return 'true';
    if (['false', '0', 'f', 'n', 'no'].includes(s)) return 'false';
    return s;
  };
  return norm(actual) === norm(wanted);
}

function appliesTo(stage: FlowStage, attributes: Record<string, AttributeValue> | null): boolean {
  if (!stage.appliesTo) return true;
  return Object.entries(stage.appliesTo).every(([k, v]) => attributeMatches(attributes?.[k], v));
}

function sideApplies(stage: FlowStage, system: System): boolean {
  return stage.side === 'both' || (stage.side === 'source_only' ? system === 'source' : system === 'target');
}

const minDate = (a: Date | null, b: Date | null) => (a && b ? (a <= b ? a : b) : (a ?? b));
const maxDate = (a: Date | null, b: Date | null) => (a && b ? (a >= b ? a : b) : (a ?? b));
const isNumber = (v: string | null | undefined): v is string => typeof v === 'string' && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(v.trim());

/** Sums `fields` over the rows (decimal, non-numbers skipped). */
function sumTotals(rows: readonly StageRow[], fields: readonly string[]): Record<string, string> | null {
  if (!fields.length) return null;
  const out: Record<string, string> = {};
  for (const f of fields) {
    let sum = new Decimal(0);
    for (const r of rows) {
      const v = r.totals?.[f];
      if (isNumber(v)) sum = sum.plus(v.trim());
    }
    out[f] = sum.toFixed();
  }
  return out;
}

/** The time that counts for timing: the latest for repeatable and many stages, the first otherwise. */
function timingTime(stage: FlowStage, e: { firstAt: Date | null; latestAt: Date | null }): Date | null {
  return stage.repeatable || stage.cardinality === 'many' ? (e.latestAt ?? e.firstAt) : e.firstAt;
}

interface Built {
  key: string;
  sourceId: string | null;
  targetId: string | null;
  attributes: Record<string, AttributeValue> | null;
  startedAt: Date;
  prior: PriorInstance | null;
}

export function evaluateFlow(input: FlowInput): FlowOutput {
  const { flow, now } = input;
  const stagesById = new Map(flow.stages.map((s) => [s.id, s]));

  // 1. Instances: the key map rows, plus every open (or reopenable) prior instance.
  const built = new Map<string, Built>();
  const prior = new Map((input.prior ?? []).map((p) => [p.flowKey, p]));
  for (const r of input.keyMap) {
    const p = prior.get(r.key) ?? null;
    built.set(r.key, {
      key: r.key,
      sourceId: r.sourceId ?? p?.sourceId ?? null,
      targetId: r.targetId ?? p?.targetId ?? null,
      attributes: r.attributes ?? p?.attributes ?? null,
      startedAt: p?.startedAt ?? r.startedAt,
      prior: p,
    });
  }
  for (const p of prior.values()) {
    if (!built.has(p.flowKey)) built.set(p.flowKey, { key: p.flowKey, sourceId: p.sourceId, targetId: p.targetId, attributes: p.attributes, startedAt: p.startedAt, prior: p });
  }

  // 2. Each system's own id → flow key.
  const byId: Record<System, Map<string, string>> = { source: new Map(), target: new Map() };
  for (const b of built.values()) {
    if (b.sourceId) byId.source.set(b.sourceId, b.key);
    if (b.targetId) byId.target.set(b.targetId, b.key);
  }
  const rowsOf = new Map<string, StageRow[]>(); // `${key}|${stage}|${system}`
  const unmappedRows: StageRow[] = [];
  for (const r of input.rows) {
    const key = byId[r.system].get(r.id);
    if (!key) {
      unmappedRows.push(r);
      continue;
    }
    const k = `${key}|${r.stageId}|${r.system}`;
    rowsOf.set(k, [...(rowsOf.get(k) ?? []), r]);
  }
  const endingsOf = new Map<string, EndingRow[]>(); // `${key}|${system}`
  for (const r of input.endingRows ?? []) {
    const key = byId[r.system].get(r.id);
    if (key) endingsOf.set(`${key}|${r.system}`, [...(endingsOf.get(`${key}|${r.system}`) ?? []), r]);
  }
  const correctionsOf = new Map<string, CorrectionRow[]>();
  for (const r of input.corrections ?? []) {
    const key = byId[r.system].get(r.id);
    if (key) correctionsOf.set(key, [...(correctionsOf.get(key) ?? []), r]);
  }

  const instances: InstanceResult[] = [];
  for (const b of [...built.values()].sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))) {
    const r = evaluateInstance(b);
    if (r) instances.push(r);
  }

  // Unmapped rows: a Review item unless a health rule says otherwise (FH §2.3).
  const unmapped: UnmappedRow[] = unmappedRows.map((r) => {
    const [v] = evaluateHealth(flow.healthRules, { kind: 'unmapped', stage: r.stageId, system: flow.systems[r.system] });
    return { system: r.system, stageId: r.stageId, id: r.id, tier: v && v.tier !== 'EXPECTED' ? v.tier : null, rule: v?.rule ?? null };
  });

  // Funnel: stage states of every instance evaluated in this run.
  const stats: StageStat[] = [];
  for (const s of flow.stages) {
    for (const system of SYSTEMS) {
      const st: StageStat = { stageId: s.id, system, done: 0, pending: 0, missing: 0, waiting: 0, na: 0 };
      for (const i of instances) {
        const e = i.events.find((x) => x.stageId === s.id && x.system === system);
        if (e) st[e.state === 'DONE' ? 'done' : e.state === 'PENDING' ? 'pending' : e.state === 'MISSING' ? 'missing' : e.state === 'WAITING' ? 'waiting' : 'na']++;
      }
      stats.push(st);
    }
  }
  return { instances, unmapped, stats };

  // ── one instance ──────────────────────────────────────────────────────────
  function evaluateInstance(b: Built): InstanceResult | null {
    const p = b.prior;
    // A closed instance stays closed unless a correction made after it closed, within reopens_for, reopens it.
    let reopened = false;
    if (p?.closedAt) {
      const window = flow.corrections?.reopensForMinutes ?? 0;
      const closedAt = p.closedAt;
      reopened = (correctionsOf.get(b.key) ?? []).some((c) => c.time > closedAt && c.time.getTime() - closedAt.getTime() <= window * MINUTE);
      if (!reopened) return null;
    }

    // Endings per system: a cancellation row, else a complete ending whose stage is done there.
    const priorStage = (stageId: string, system: System) => p?.stages.find((s) => s.stageId === stageId && s.system === system) ?? null;
    const rawDone = (stage: FlowStage, system: System): boolean => {
      if (!stage.enabled || !sideApplies(stage, system) || !appliesTo(stage, b.attributes)) return false;
      if (stage.fromKeyMap) return keyMapField(stage.fromKeyMap) !== null || priorStage(stage.id, system)?.state === 'DONE';
      return (rowsOf.get(`${b.key}|${stage.id}|${system}`)?.length ?? 0) > 0 || priorStage(stage.id, system)?.state === 'DONE';
    };
    const ending: Record<System, { name: string; kind: 'complete' | 'cancel'; at: Date | null } | null> = { source: null, target: null };
    for (const system of SYSTEMS) {
      for (const e of flow.endings.filter((x) => x.kind === 'cancel')) {
        const rows = (endingsOf.get(`${b.key}|${system}`) ?? []).filter((r) => r.ending === e.name);
        if (rows.length) {
          ending[system] = { name: e.name, kind: 'cancel', at: rows.reduce<Date | null>((m, r) => minDate(m, r.time), null) };
          break;
        }
      }
      if (!ending[system]) {
        const prev = system === 'source' ? p?.endingSource : p?.endingTarget;
        const complete = flow.endings.find((e) => e.kind === 'complete' && (rawDone(stagesById.get(e.whenStageDone!)!, system) || prev === e.name));
        if (complete) ending[system] = { name: complete.name, kind: 'complete', at: null };
      }
    }

    // Stage events, in stage order (`after` always names an earlier stage).
    const events: StageEvent[] = [];
    const eventOf = (stageId: string, system: System) => events.find((e) => e.stageId === stageId && e.system === system)!;
    for (const stage of flow.stages) {
      for (const system of SYSTEMS) events.push(stageEvent(stage, system));
    }

    function keyMapField(field: string): AttributeValue {
      const v = field === 'source_id' ? b.sourceId : field === 'target_id' ? b.targetId : (b.attributes?.[field] ?? null);
      return v === '' ? null : v;
    }

    function stageEvent(stage: FlowStage, system: System): StageEvent {
      const ps = priorStage(stage.id, system);
      const base = { stageId: stage.id, system, overdue: false, outOfOrder: false, dueAt: null, worstValueTier: null, problems: [] as Problem[] };
      const cancelled = ending[system]?.kind === 'cancel';
      const na = !stage.enabled || !sideApplies(stage, system) || !appliesTo(stage, b.attributes);
      if (na) return { ...base, state: 'NA', firstAt: null, latestAt: null, occurrences: 0, totals: null };

      // Done? Rows now, the key map field, or done in an earlier run (rows can leave the look-back window).
      let firstAt: Date | null = null;
      let latestAt: Date | null = null;
      let occurrences = 0;
      let totals: Record<string, string> | null = null;
      let done = false;
      if (stage.fromKeyMap) {
        if (keyMapField(stage.fromKeyMap) !== null) {
          done = true;
          firstAt = ps?.firstAt ?? now; // first seen
          latestAt = firstAt;
          occurrences = 1;
        }
      } else {
        const rows = rowsOf.get(`${b.key}|${stage.id}|${system}`) ?? [];
        if (rows.length) {
          done = true;
          for (const r of rows) {
            firstAt = minDate(firstAt, r.time);
            latestAt = maxDate(latestAt, r.time);
          }
          firstAt ??= ps?.firstAt ?? now;
          latestAt ??= firstAt;
          occurrences = stage.cardinality === 'many' ? new Set(rows.map((r, i) => r.lineKey ?? `#${i}`)).size : rows.length;
          totals = stage.cardinality === 'many' ? sumTotals(rows, stage.totals) : null;
        }
      }
      if (!done && ps?.state === 'DONE') {
        done = true;
        firstAt = ps.firstAt;
        latestAt = ps.latestAt;
        occurrences = ps.occurrences;
        totals = ps.totals;
      } else if (done && ps?.state === 'DONE') {
        firstAt = minDate(firstAt, ps.firstAt);
        latestAt = maxDate(latestAt, ps.latestAt);
      }

      // The predecessor: the nearest earlier `after` stage that applies. For a both-sides stage it is the one
      // in this system; a one-side stage (e.g. "created in Vertrax") tracks a cross-system step, so its
      // predecessor counts as soon as either system has it (D-138).
      const systemsOfPred: readonly System[] = stage.side === 'both' ? [system] : SYSTEMS;
      const predEvent = (id: string): StageEvent | null => {
        const evs = systemsOfPred.map((x) => eventOf(id, x)).filter((e) => e.state !== 'NA');
        if (!evs.length) return null;
        const done = evs.filter((e) => e.state === 'DONE');
        if (!done.length) return evs[0]!;
        const st = stagesById.get(id)!;
        return done.reduce((m, e) => (timingTime(st, e)! < timingTime(st, m)! ? e : m));
      };
      let predId = stage.after;
      while (predId && !predEvent(predId)) predId = stagesById.get(predId)!.after;
      const pred = predId ? predEvent(predId) : null;
      const predStage = predId ? stagesById.get(predId)! : null;
      const predTime = stage.after ? (pred ? (pred.state === 'DONE' ? timingTime(predStage!, pred) : null) : b.startedAt) : null;
      const predDone = stage.after ? (pred ? pred.state === 'DONE' : true) : true;
      const dueAt = predTime && stage.withinMinutes !== null ? new Date(predTime.getTime() + stage.withinMinutes * MINUTE) : null;

      if (done) {
        const outOfOrder = Boolean(stage.after && pred && (pred.state !== 'DONE' || (pred.firstAt && firstAt && firstAt < pred.firstAt)));
        const worstValueTier = stage.compare ? (input.valueTiers?.[b.key]?.[stage.id] ?? null) : null;
        return { ...base, state: 'DONE', firstAt, latestAt, occurrences, totals, outOfOrder, dueAt, worstValueTier };
      }
      // A cancelled system expects no more stages.
      if (cancelled) return { ...base, state: 'NA', firstAt: null, latestAt: null, occurrences: 0, totals: null };
      if (!predDone) return { ...base, state: 'WAITING', firstAt: null, latestAt: null, occurrences: 0, totals: null, dueAt };
      const overdue = dueAt !== null && now > dueAt;
      return { ...base, state: overdue ? 'MISSING' : 'PENDING', firstAt: null, latestAt: null, occurrences: 0, totals: null, overdue, dueAt };
    }

    // Health: per stage (both systems together), cancel endings, and ended differently.
    const problems: Problem[] = [];
    let expected = false;
    const faultOf = (facet: Facet, ev: HealthEvent): System | null => {
      if (ev.kind !== 'stage') return null;
      if (facet === 'missing') return ev.source === 'MISSING' && ev.target !== 'MISSING' ? 'source' : ev.target === 'MISSING' && ev.source !== 'MISSING' ? 'target' : null;
      if (facet === 'lag') return ev.targetLagMinutes! > 0 ? 'target' : 'source';
      if (facet === 'outOfOrder') {
        const [s, t] = [eventOf(ev.stage, 'source')?.outOfOrder, eventOf(ev.stage, 'target')?.outOfOrder];
        return s && !t ? 'source' : t && !s ? 'target' : null;
      }
      return null;
    };
    const record = (stageId: string | null, ev: HealthEvent) => {
      for (const v of evaluateHealth(flow.healthRules, ev)) {
        if (v.tier === 'EXPECTED') {
          expected = true;
          continue;
        }
        const problem: Problem = { stageId, system: faultOf(v.facet, ev), rule: v.rule, facet: v.facet, tier: v.tier, kind: v.kind, detail: v.detail };
        problems.push(problem);
        for (const e of events) if (e.stageId === stageId && (problem.system === null || e.system === problem.system)) e.problems.push(problem);
      }
    };
    for (const stage of flow.stages) {
      const s = eventOf(stage.id, 'source');
      const t = eventOf(stage.id, 'target');
      const bothDone = s.state === 'DONE' && t.state === 'DONE';
      const lag = bothDone && s.firstAt && t.firstAt ? Math.round((timingTime(stage, t)!.getTime() - timingTime(stage, s)!.getTime()) / MINUTE) : null;
      record(stage.id, {
        kind: 'stage',
        stage: stage.id,
        source: s.state,
        target: t.state,
        overdue: s.overdue || t.overdue,
        outOfOrder: s.outOfOrder || t.outOfOrder,
        counts: stage.cardinality === 'many' && bothDone ? { source: s.occurrences, target: t.occurrences } : null,
        totals: stage.cardinality === 'many' && bothDone && s.totals && t.totals ? { source: s.totals, target: t.totals } : null,
        targetLagMinutes: lag,
        valueTier: worstTier([s.worstValueTier, t.worstValueTier]),
        systems: flow.systems,
      });
    }
    for (const e of flow.endings.filter((x) => x.kind === 'cancel')) {
      const s = ending.source?.name === e.name ? ending.source : null;
      const t = ending.target?.name === e.name ? ending.target : null;
      if (!s === !t) continue; // both or neither
      const other: System = s ? 'target' : 'source';
      if (ending[other]) continue; // ended differently: reported below
      const overdue = now.getTime() - (s ?? t)!.at!.getTime() > (e.withinMinutes ?? 60) * MINUTE;
      const state = (sys: System): StageState => (ending[sys]?.name === e.name ? 'DONE' : overdue ? 'MISSING' : 'PENDING');
      record(`ending:${e.name}`, {
        kind: 'stage',
        stage: `ending:${e.name}`,
        source: state('source'),
        target: state('target'),
        overdue,
        outOfOrder: false,
        counts: null,
        totals: null,
        targetLagMinutes: null,
        valueTier: null,
        systems: flow.systems,
      });
    }
    if (ending.source && ending.target && ending.source.name !== ending.target.name) {
      record(null, { kind: 'ending', detail: `${flow.systems.source}: ${ending.source.name}, ${flow.systems.target}: ${ending.target.name}` });
    }

    // Timeout and closing. An ended instance stays open while a stage is still within its limit (e.g. the
    // invoice after completion, D-138).
    const stillPending = events.some((e) => e.state === 'PENDING');
    const bothEnded = Boolean(ending.source && ending.target) && !stillPending;
    const timedOut = !bothEnded && now.getTime() - b.startedAt.getTime() > flow.trackForMinutes * MINUTE;
    if (timedOut) {
      problems.push({ stageId: null, system: null, rule: null, facet: 'timeout', tier: 'EXTREME', kind: 'progression', detail: `Still open after ${formatDuration(flow.trackForMinutes)}` });
    }

    // Problems accepted in triage count as Expected (never a timeout).
    const accepted = new Set(p?.accepted ?? []);
    if (accepted.size) for (const x of problems) if (x.facet !== 'timeout' && accepted.has(problemSignature(x))) x.accepted = true;

    // Status (FH §4.4) and tier.
    const { status, tier } = statusOf({
      problems,
      bothEnded,
      cancelled: ending.source?.kind === 'cancel',
      expected: expected || events.some((e) => e.worstValueTier === 'EXPECTED'),
    });
    const open = problems.filter((x) => !x.accepted);

    const closes = bothEnded || timedOut;
    const closedAt = closes ? (p?.closedAt && !reopened ? p.closedAt : now) : null;
    const reopenedAt = reopened ? now : (p?.reopenedAt ?? null);

    // Transition: anything that changed, with a reason (CLAUDE.md: never close without one).
    let transition: Transition | null = null;
    const changed = !p || p.status !== status || p.tier !== tier || reopened || (closes && !p.closedAt);
    if (changed) {
      const why = closes
        ? timedOut
          ? `Timed out: still open after ${formatDuration(flow.trackForMinutes)}`
          : status === 'COMPLETED'
            ? 'Completed in both systems'
            : status === 'CANCELLED'
              ? 'Cancelled in both systems'
              : `Ended in both systems with problems: ${describe(worstFirst(open)[0]!)}`
        : open.length
          ? describe(worstFirst(open)[0]!)
          : p
            ? 'Back on track'
            : 'First seen';
      transition = { fromStatus: p?.status ?? null, toStatus: status, fromTier: p?.tier ?? null, toTier: tier, reason: reopened ? `Reopened by a correction; ${lowerFirst(why)}` : why };
    }

    return {
      flowKey: b.key,
      sourceId: b.sourceId,
      targetId: b.targetId,
      attributes: b.attributes,
      startedAt: b.startedAt,
      status,
      tier,
      endingSource: ending.source?.name ?? null,
      endingTarget: ending.target?.name ?? null,
      closedAt,
      reopenedAt,
      events,
      problems,
      isNew: !p,
      transition,
    };
  }
}

/**
 * Identifies a problem across runs without its values (stage, system at fault, facet, rule), so an
 * acceptance still holds when, say, the totals change by a few gallons.
 */
export function problemSignature(p: Pick<Problem, 'kind' | 'stageId' | 'system' | 'facet' | 'rule'>): string {
  return `${p.kind}:${p.stageId ?? '*'}:${p.system ?? '*'}:${p.facet}:${p.rule ?? ''}`;
}

/**
 * Status and tier from an instance's problems (FH §4.4): a timeout or an Extreme progression problem is Broken,
 * then value problems Diverged, other progression problems Delayed, else Completed / Cancelled when both systems
 * ended, else Healthy. Accepted problems count as Expected. Used by the engine and when a triage is accepted.
 */
export function statusOf(x: { problems: readonly Problem[]; bothEnded: boolean; cancelled: boolean; expected: boolean }): { status: FlowStatus; tier: Tier } {
  const open = x.problems.filter((p) => !p.accepted || p.facet === 'timeout');
  const progression = open.filter((p) => p.kind === 'progression');
  let status: FlowStatus;
  if (open.some((p) => p.facet === 'timeout') || progression.some((p) => p.tier === 'EXTREME')) status = 'BROKEN';
  else if (open.some((p) => p.kind === 'value')) status = 'DIVERGED';
  else if (progression.length) status = 'DELAYED';
  else if (x.bothEnded) status = x.cancelled ? 'CANCELLED' : 'COMPLETED';
  else status = 'HEALTHY';
  const tier: Tier = open.length ? worstTier(open.map((p) => p.tier))! : x.expected || x.problems.length > 0 ? 'EXPECTED' : 'MATCH';
  return { status, tier };
}

/** Extreme before Review, progression before value problems; stable otherwise. */
export function worstFirst(problems: readonly Problem[]): Problem[] {
  const rank = (p: Problem) => (p.tier === 'EXTREME' ? 0 : 1) + (p.kind === 'progression' ? 0 : 0.5);
  return [...problems].sort((a, b) => rank(a) - rank(b));
}

function describe(p: Problem): string {
  return p.rule ? `${p.rule} (${p.detail})` : p.detail;
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export function formatDuration(minutes: number): string {
  if (minutes % (24 * 60) === 0 && minutes >= 24 * 60 * 2) return `${minutes / (24 * 60)}d`;
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}
