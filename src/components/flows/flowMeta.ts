import { Ban, CheckCheck, CheckCircle2, CircleDashed, Clock, GitCompareArrows, XCircle, type LucideIcon } from 'lucide-react';
import { t } from '@/i18n/en';

/**
 * How a flow status (FH §4.4) and a stage state look: icon + text + colour token, never colour alone.
 * Broken uses the fail colour, Diverged and Delayed the Review colour (Delayed with a clock), Completed the
 * pass colour, Cancelled the neutral one.
 */
export type FlowStatusKey = keyof typeof t.flows.status;
export interface FlowStatusMeta {
  key: FlowStatusKey;
  label: string;
  hint: string;
  Icon: LucideIcon;
  text: string;
  bg: string;
  /** Solid fill for charts. */
  fill: string;
}

const STATUS: Record<FlowStatusKey, Omit<FlowStatusMeta, 'key' | 'label' | 'hint'>> = {
  BROKEN: { Icon: XCircle, text: 'text-status-fail', bg: 'bg-status-fail-bg', fill: 'var(--status-fail)' },
  DIVERGED: { Icon: GitCompareArrows, text: 'text-tier-review', bg: 'bg-tier-review-bg', fill: 'var(--tier-review)' },
  DELAYED: { Icon: Clock, text: 'text-tier-review', bg: 'bg-tier-review-bg', fill: 'var(--tier-expected)' },
  HEALTHY: { Icon: CheckCircle2, text: 'text-status-pass', bg: 'bg-status-pass-bg', fill: 'var(--status-pass)' },
  COMPLETED: { Icon: CheckCheck, text: 'text-status-pass', bg: 'bg-status-pass-bg', fill: 'var(--brand-primary)' },
  CANCELLED: { Icon: Ban, text: 'text-status-skipped', bg: 'bg-status-skipped-bg', fill: 'var(--status-skipped)' },
};

export function flowStatusMeta(status: string): FlowStatusMeta {
  const key = (status in STATUS ? status : 'HEALTHY') as FlowStatusKey;
  return { key, ...t.flows.status[key], ...STATUS[key] };
}

export type StageStateKey = keyof typeof t.flows.state;
const STATE: Record<StageStateKey, { Icon: LucideIcon; text: string; fill: string }> = {
  DONE: { Icon: CheckCircle2, text: 'text-status-pass', fill: 'var(--status-pass)' },
  PENDING: { Icon: Clock, text: 'text-muted-foreground', fill: 'var(--status-skipped)' },
  MISSING: { Icon: XCircle, text: 'text-status-fail', fill: 'var(--status-fail)' },
  WAITING: { Icon: CircleDashed, text: 'text-muted-foreground', fill: 'var(--status-skipped)' },
  NA: { Icon: CircleDashed, text: 'text-muted-foreground', fill: 'var(--status-skipped)' },
};
export function stageStateMeta(state: string) {
  const key = (state in STATE ? state : 'NA') as StageStateKey;
  return { key, label: t.flows.state[key], ...STATE[key] };
}

/** "3h 15m", "2d 4h", "45m" from minutes. */
export function humanMinutes(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m}m`;
  if (m < 48 * 60) return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return h ? `${d}d ${h}h` : `${d}d`;
}
