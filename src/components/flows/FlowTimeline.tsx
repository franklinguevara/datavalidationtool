'use client';

import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n/en';
import { formatDateTime } from '@/lib/format';
import { humanMinutes, stageStateMeta } from './flowMeta';

const O = t.flows.order;

export interface TimelineStage {
  id: string;
  label: string;
  withinMinutes: number | null;
  repeatable: boolean;
}
export interface TimelineEvent {
  stageId: string;
  system: 'source' | 'target';
  state: string;
  firstAt: string | null;
  latestAt: string | null;
  occurrences: number;
  dueAt: string | null;
  overdue: boolean;
}

const PAD_L = 84;
const PAD_R = 24;
const FONT = 12;
const LEVEL = 16; // label row height
const LEVELS = 4;
const CHAR = 6.6; // approx. width of a 12px character
const MIN_W = 640;

interface Placed {
  e: TimelineEvent;
  x: number;
  text: string;
  level: number;
}

/**
 * Greedy label rows: each label takes the first row (nearest its lane) where it does not overlap the
 * labels already placed, so names never collide; beyond the last row the label is cut to "…".
 */
function placeLabels(items: { e: TimelineEvent; x: number; text: string }[]): Placed[] {
  const ends: { from: number; to: number }[][] = Array.from({ length: LEVELS }, () => []);
  return [...items]
    .sort((a, b) => a.x - b.x)
    .map((it) => {
      const w = it.text.length * CHAR;
      const from = it.x - w / 2;
      const to = it.x + w / 2;
      let level = ends.findIndex((row) => row.every((r) => to + 6 < r.from || from - 6 > r.to));
      let text = it.text;
      if (level < 0) {
        level = LEVELS - 1;
        text = '…';
      }
      ends[level]!.push({ from, to });
      return { ...it, text, level };
    });
}

/**
 * Two-lane timeline (FH §7): the system of record above, the parallel system below; one marker per stage
 * at its time. Shape and text carry the state as well as colour: Done is a filled circle, Pending a ring,
 * Missing a cross at its due time with "Missing — due …". The time limit is a light band ending at the due
 * time; repeats and multiple deliveries show as stacked markers with "×n". Drawn at the container's real
 * width (text never scales); the stage table under it has every fact in text.
 */
export function FlowTimeline({
  flowKey,
  systems,
  stages,
  events,
  startedAt,
  until,
  timezone,
}: {
  flowKey: string;
  systems: { source: string; target: string };
  stages: TimelineStage[];
  events: TimelineEvent[];
  startedAt: string;
  /** The engine's clock for the last evaluation (or the close time); the "Now" line. */
  until: string | null;
  timezone: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(960);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(MIN_W, Math.floor(entry!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const stage = new Map(stages.map((s) => [s.id, s]));
  const at = (e: TimelineEvent) => (e.state === 'DONE' ? (stage.get(e.stageId)?.repeatable ? (e.latestAt ?? e.firstAt) : (e.firstAt ?? e.latestAt)) : e.dueAt);
  // The range covers the order's life up to "now"; due times only matter for stages not done yet.
  const times = [startedAt, until, ...events.flatMap((e) => [at(e), e.state === 'DONE' ? null : e.dueAt])].filter((x): x is string => Boolean(x)).map((x) => new Date(x).getTime());
  const t0 = Math.min(...times);
  const t1 = Math.max(...times, t0 + 3_600_000);
  const span = t1 - t0;
  const x = (ms: number) => PAD_L + Math.min(1, Math.max(0, (ms - t0) / span)) * (width - PAD_L - PAD_R);
  const nowMs = until ? new Date(until).getTime() : null;
  const tickCount = Math.max(2, Math.min(6, Math.floor((width - PAD_L) / 170)));
  const ticks = Array.from({ length: tickCount }, (_, i) => t0 + (span * i) / (tickCount - 1));

  // Layout: labels of the system of record stack upward above its lane, the parallel system's downward below.
  const top = 28;
  const lane = { source: top + LEVELS * LEVEL + 14, target: top + LEVELS * LEVEL + 14 + 56 } as const;
  const height = lane.target + 14 + LEVELS * LEVEL + 30;

  const placed = (['source', 'target'] as const).flatMap((system) =>
    placeLabels(
      events
        .filter((e) => e.system === system && at(e))
        .map((e) => {
          const s = stage.get(e.stageId);
          const over = e.overdue && nowMs !== null && e.dueAt ? humanMinutes((nowMs - new Date(e.dueAt).getTime()) / 60000) : null;
          const text = e.state === 'MISSING' ? `${s?.label ?? e.stageId}: ${O.missingDue(formatDateTime(e.dueAt, timezone), over)}` : `${s?.label ?? e.stageId}${e.occurrences > 1 ? ` ${O.times(e.occurrences)}` : ''}`;
          return { e, x: x(new Date(at(e)!).getTime()), text };
        }),
    ),
  );

  return (
    <div ref={host} tabIndex={0} role="region" aria-label={O.timeline} className="overflow-x-auto rounded-md border bg-surface focus-visible:outline-2 focus-visible:outline-brand">
      <svg width={width} height={height} role="img" aria-label={O.timelineLabel(flowKey)} className="block">
        {ticks.map((tk) => (
          <g key={tk}>
            <line x1={x(tk)} x2={x(tk)} y1={top} y2={height - 26} stroke="var(--border)" strokeWidth={1} />
            <text x={x(tk)} y={height - 8} textAnchor={tk === ticks[0] ? 'start' : tk === ticks[ticks.length - 1] ? 'end' : 'middle'} fontSize={11} fill="var(--muted-foreground)">
              {formatDateTime(new Date(tk), timezone)}
            </text>
          </g>
        ))}
        {(['source', 'target'] as const).map((system) => (
          <g key={system}>
            <line x1={PAD_L} x2={width - PAD_R} y1={lane[system]} y2={lane[system]} stroke="var(--border-strong)" strokeWidth={1} />
            <text x={8} y={lane[system] + 4} fontSize={FONT} fontWeight={600} fill="var(--foreground)">
              {systems[system]}
            </text>
          </g>
        ))}
        {/* Time-limit bands, under the markers. */}
        {events.map((e) => {
          const s = stage.get(e.stageId);
          if (!e.dueAt || !s?.withinMinutes) return null;
          const end = new Date(e.dueAt).getTime();
          const x0 = x(end - s.withinMinutes * 60_000);
          return <rect key={`band-${e.stageId}-${e.system}`} x={x0} width={Math.max(2, x(end) - x0)} y={lane[e.system] - 8} height={16} rx={4} fill="var(--brand-primary)" opacity={0.08} />;
        })}
        {nowMs !== null ? (
          <g>
            <line x1={x(nowMs)} x2={x(nowMs)} y1={top - 6} y2={height - 26} stroke="var(--muted-foreground)" strokeWidth={1.5} strokeDasharray="6 4" />
            <text x={x(nowMs)} y={top - 10} textAnchor="middle" fontSize={11} fill="var(--muted-foreground)">
              {O.now}
            </text>
          </g>
        ) : null}
        {placed.map(({ e, x: cx, text, level }) => {
          const y = lane[e.system];
          const m = stageStateMeta(e.state);
          const s = stage.get(e.stageId);
          const above = e.system === 'source';
          const labelY = above ? y - 14 - level * LEVEL : y + 22 + level * LEVEL;
          const when = at(e)!;
          const tip = `${s?.label ?? e.stageId} · ${systems[e.system]} · ${m.label}${e.state === 'DONE' ? ` · ${formatDateTime(when, timezone)}` : e.dueAt ? ` · ${O.due(formatDateTime(e.dueAt, timezone))}` : ''}`;
          return (
            <g key={`${e.stageId}-${e.system}`}>
              <title>{tip}</title>
              {level > 0 ? <line x1={cx} x2={cx} y1={above ? labelY + 4 : y + 8} y2={above ? y - 8 : labelY - 11} stroke="var(--border-strong)" strokeWidth={1} /> : null}
              {e.state === 'DONE' && e.occurrences > 1 ? <circle cx={cx + 5} cy={y - 3} r={5} fill={m.fill} stroke="var(--surface)" strokeWidth={2} /> : null}
              {e.state === 'DONE' ? (
                <circle cx={cx} cy={y} r={5} fill={m.fill} stroke="var(--surface)" strokeWidth={2} />
              ) : e.state === 'MISSING' ? (
                <path d={`M${cx - 5} ${y - 5}L${cx + 5} ${y + 5}M${cx + 5} ${y - 5}L${cx - 5} ${y + 5}`} stroke={m.fill} strokeWidth={2.5} strokeLinecap="round" />
              ) : (
                <circle cx={cx} cy={y} r={4} fill="var(--surface)" stroke={m.fill} strokeWidth={2} />
              )}
              <text
                x={Math.min(Math.max(cx, PAD_L + (text.length * CHAR) / 2), width - PAD_R - (text.length * CHAR) / 2)}
                y={labelY}
                textAnchor="middle"
                fontSize={FONT}
                fill={e.state === 'MISSING' ? 'var(--status-fail)' : 'var(--foreground)'}
                fontWeight={e.state === 'MISSING' ? 600 : 400}
              >
                {text}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
