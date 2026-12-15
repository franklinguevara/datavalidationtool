/**
 * Pure helpers for the monitor UI (SPEC_MONITORS_AND_RULES §12.2–12.4): trigger text, window text, board
 * order and the stored-row → `MonitorInput` mapping the wizard and the enabled toggle send back.
 * No I/O, no framework imports.
 */
import { describeSchedule, type ScheduleConfig } from '@/lib/schedule';
import type { MonitorInput } from '@/lib/validation/monitor';
import type { WindowMode } from '@/lib/windows';

export type LinkCondition = 'ON_SUCCESS' | 'ON_COMPLETION';

export interface WindowSettings {
  windowMode: WindowMode | string;
  windowConfig: { rollingMinutes?: number; lagMinutes?: number } | null | unknown;
}

/** "90 min", "1 h", "1 h 30 min", "2 days". */
export function minutesText(m: number): string {
  if (m % 1440 === 0 && m >= 1440) return `${m / 1440} ${m === 1440 ? 'day' : 'days'}`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${r} min` : `${h} h`;
}

function cfg(w: WindowSettings): { rollingMinutes?: number; lagMinutes?: number } {
  return w.windowConfig && typeof w.windowConfig === 'object' ? (w.windowConfig as { rollingMinutes?: number; lagMinutes?: number }) : {};
}

/** "window: last hour" / "window: previous interval, 30 min lag" / null when the monitor has none. */
export function windowText(w: WindowSettings): string | null {
  const c = cfg(w);
  const lag = c.lagMinutes ? `, ${minutesText(c.lagMinutes)} lag` : '';
  if (w.windowMode === 'PREVIOUS_INTERVAL') return `window: previous interval${lag}`;
  if (w.windowMode === 'ROLLING' && c.rollingMinutes) {
    const len = c.rollingMinutes === 60 ? 'hour' : c.rollingMinutes === 1440 ? 'day' : minutesText(c.rollingMinutes);
    return `window: last ${len}${lag}`;
  }
  return null;
}

/** Schedule summary without the time zone suffix (the board shows the zone once, elsewhere). */
export function scheduleText(config: ScheduleConfig | null | undefined, timezone: string): string {
  const s = describeSchedule(config ?? { type: 'MANUAL' }, timezone);
  return s.endsWith(` ${timezone}`) ? s.slice(0, -timezone.length - 1) : s;
}

/**
 * The trigger line of a monitor (§12.2): "Every hour at :05 · window: last hour", "After Transactions (hourly)",
 * "Daily 23:30 · after Orders". Manual-only monitors with upstream links read as chained only.
 */
export function triggerText(m: WindowSettings & { scheduleConfig: unknown; timezone: string; upstream: { name: string; condition: LinkCondition }[] }): string {
  const schedule = (m.scheduleConfig as ScheduleConfig | null) ?? { type: 'MANUAL' };
  const after = m.upstream.length
    ? `after ${m.upstream.map((u) => (u.condition === 'ON_SUCCESS' ? `${u.name} succeeds` : u.name)).join(', ')}`
    : null;
  const parts: string[] = [];
  if (schedule.type !== 'MANUAL' || !after) parts.push(scheduleText(schedule, m.timezone));
  if (after) parts.push(after);
  const w = windowText(m);
  if (w) parts.push(w);
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const ATTENTION: Record<string, number> = { FAILED: 0, NEEDS_REVIEW: 1, NOT_READY: 2 };

/** §12.2 default order: Failed, Needs review, Not ready, then by next run (soonest first; none last), then name. */
export function byBoardOrder<T extends { name: string; lastStatus: string | null; nextRun: Date | string | null }>(a: T, b: T): number {
  const ra = ATTENTION[a.lastStatus ?? ''] ?? 3;
  const rb = ATTENTION[b.lastStatus ?? ''] ?? 3;
  if (ra !== rb) return ra - rb;
  const na = a.nextRun ? new Date(a.nextRun).getTime() : Infinity;
  const nb = b.nextRun ? new Date(b.nextRun).getTime() : Infinity;
  if (na !== nb) return na - nb;
  return a.name.localeCompare(b.name);
}

/** What the board says about freshness: null when the monitor has no freshness check. */
export function freshnessState(hasFreshness: boolean, last: { status: string; statusReason: string | null } | null): 'waiting' | 'notReady' | 'ready' | 'configured' | null {
  if (!hasFreshness) return null;
  if (!last) return 'configured';
  if (last.status === 'RUNNING' && last.statusReason?.startsWith('Waiting for data')) return 'waiting';
  if (last.status === 'NOT_READY') return 'notReady';
  if (last.status === 'RUNNING') return 'configured';
  return 'ready';
}

/** A stored monitor (as `getMonitor` returns it) → the body `PUT /api/monitors/:id` takes. */
export interface StoredMonitor extends WindowSettings {
  name: string;
  description: string | null;
  enabled: boolean;
  checkSelection: unknown;
  scheduleConfig: unknown;
  timezone: string;
  keepMatchedKeys: boolean;
  freshnessConfig?: unknown;
  sourceConnection: { id: string };
  targetConnection: { id: string };
  querySet: { id: string };
  ruleSet: { id: string } | null;
  upstream: { condition: LinkCondition | string; upstream: { id: string } }[];
  bridgeConnection?: { id: string } | null;
  flowDefinition?: { id: string } | null;
}

export function monitorToInput(m: StoredMonitor): MonitorInput {
  const c = cfg(m);
  const window: MonitorInput['window'] =
    m.windowMode === 'ROLLING'
      ? { mode: 'ROLLING', rollingMinutes: c.rollingMinutes ?? 60, lagMinutes: c.lagMinutes ?? 0 }
      : m.windowMode === 'PREVIOUS_INTERVAL'
        ? { mode: 'PREVIOUS_INTERVAL', lagMinutes: c.lagMinutes ?? 0 }
        : { mode: 'NONE' };
  const f = m.freshnessConfig as MonitorInput['freshness'] | null | undefined;
  return {
    name: m.name,
    description: m.description,
    sourceConnectionId: m.sourceConnection.id,
    targetConnectionId: m.targetConnection.id,
    querySetId: m.querySet.id,
    checkSelection: Array.isArray(m.checkSelection) ? (m.checkSelection as string[]) : 'ALL',
    ruleSetId: m.ruleSet?.id ?? null,
    enabled: m.enabled,
    schedule: ((m.scheduleConfig as ScheduleConfig | null) ?? { type: 'MANUAL' }) as MonitorInput['schedule'],
    timezone: m.timezone,
    window,
    freshness: f && (f.sourceSql || f.targetSql) ? { sourceSql: f.sourceSql ?? null, targetSql: f.targetSql ?? null, retryEveryMinutes: f.retryEveryMinutes ?? 15, maxWaitMinutes: f.maxWaitMinutes ?? 120 } : null,
    keepMatchedKeys: m.keepMatchedKeys,
    upstream: m.upstream.map((u) => ({ monitorId: u.upstream.id, condition: u.condition === 'ON_COMPLETION' ? 'ON_COMPLETION' : 'ON_SUCCESS' })),
    bridgeConnectionId: m.bridgeConnection?.id ?? null,
    flowDefinitionId: m.flowDefinition?.id ?? null,
  };
}

/** Wizard step (0–4) an API or validator issue path belongs to (§12.3). */
export function stepOfPath(path: string): 0 | 1 | 2 | 3 | 4 {
  const head = path.split('.')[0] ?? '';
  if (head === 'name' || head === 'description') return 0;
  if (head === 'sourceConnectionId' || head === 'targetConnectionId' || head === 'bridgeConnectionId') return 1;
  if (head === 'querySetId' || head === 'checkSelection') return 2;
  if (head === 'ruleSetId' || head === 'flowDefinitionId') return 3;
  return 4;
}
