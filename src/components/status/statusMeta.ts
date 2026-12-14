import { AlertTriangle, CheckCircle2, CircleDashed, Clock, Eye, Loader, MinusCircle, ShieldCheck, XCircle, type LucideIcon } from 'lucide-react';
import { t } from '@/i18n/en';

/**
 * DESIGN_SPEC §5: the one source of truth for how a status looks and reads. Every badge, icon,
 * dot, chart series and export label comes from here.
 */
export type StatusKey = keyof typeof t.status;
export type StatusTone = 'pass' | 'fail' | 'error' | 'running' | 'accepted' | 'skipped' | 'expected' | 'review';

export interface StatusMeta {
  key: StatusKey;
  label: string;
  description: string;
  Icon: LucideIcon;
  tone: StatusTone;
  /** Text colour class (icon + label). */
  text: string;
  /** Tinted background for badges and row highlights. */
  bg: string;
  /** Solid fill for dots, bars and chart marks. */
  solid: string;
  /** Sort order for "needs attention first" (lower = more urgent). */
  rank: number;
}

const TONES: Record<StatusTone, Pick<StatusMeta, 'text' | 'bg' | 'solid'>> = {
  pass: { text: 'text-status-pass', bg: 'bg-status-pass-bg', solid: 'bg-status-pass' },
  fail: { text: 'text-status-fail', bg: 'bg-status-fail-bg', solid: 'bg-status-fail' },
  error: { text: 'text-status-error', bg: 'bg-status-error-bg', solid: 'bg-status-error' },
  running: { text: 'text-status-running', bg: 'bg-status-running-bg', solid: 'bg-status-running' },
  accepted: { text: 'text-status-accepted', bg: 'bg-status-accepted-bg', solid: 'bg-status-accepted' },
  skipped: { text: 'text-status-skipped', bg: 'bg-status-skipped-bg', solid: 'bg-status-skipped' },
  // Difference tiers (SPEC_MONITORS_AND_RULES §12.1)
  expected: { text: 'text-tier-expected', bg: 'bg-tier-expected-bg', solid: 'bg-tier-expected' },
  review: { text: 'text-tier-review', bg: 'bg-tier-review-bg', solid: 'bg-tier-review' },
};

const DEF: Record<StatusKey, { Icon: LucideIcon; tone: StatusTone; rank: number }> = {
  FAIL: { Icon: XCircle, tone: 'fail', rank: 0 },
  FAILED: { Icon: XCircle, tone: 'fail', rank: 0 },
  NEEDS_REVIEW: { Icon: Eye, tone: 'review', rank: 0.5 },
  ERROR: { Icon: AlertTriangle, tone: 'error', rank: 1 },
  RUNNING: { Icon: Loader, tone: 'running', rank: 2 },
  OPEN: { Icon: CircleDashed, tone: 'skipped', rank: 3 },
  PASSED_WITH_EXCEPTIONS: { Icon: ShieldCheck, tone: 'accepted', rank: 4 },
  ACCEPTED: { Icon: ShieldCheck, tone: 'accepted', rank: 4 },
  NOT_READY: { Icon: Clock, tone: 'error', rank: 1.5 },
  SKIPPED: { Icon: MinusCircle, tone: 'skipped', rank: 5 },
  PASS: { Icon: CheckCircle2, tone: 'pass', rank: 6 },
  PASSED: { Icon: CheckCircle2, tone: 'pass', rank: 6 },
  NOT_CLASSIFIED: { Icon: CircleDashed, tone: 'skipped', rank: 6.5 },
  NONE: { Icon: MinusCircle, tone: 'skipped', rank: 7 },
};

export function statusMeta(status: string | null | undefined): StatusMeta {
  const key = (status && status in DEF ? status : 'NONE') as StatusKey;
  const d = DEF[key];
  return { key, ...t.status[key], ...d, ...TONES[d.tone] };
}

/** Compare two statuses for "needs attention first" sorting (§6.1, §6.4). */
/** The status a run shows: its tier status (A3) once classified, else the Phase 1 status. */
export function runDisplayStatus(run: { status: string; tierStatus?: string | null }): string {
  // RUNNING / ERROR / SKIPPED / NOT_READY say more than a tier status computed from the checks that did run.
  if (run.tierStatus && !['RUNNING', 'ERROR', 'SKIPPED', 'NOT_READY'].includes(run.status)) return run.tierStatus;
  return run.status;
}

export const byAttention = (a: string | null | undefined, b: string | null | undefined) => statusMeta(a).rank - statusMeta(b).rank;
