import { cn } from 'cn';

const STYLES: Record<string, string> = {
  PASS: 'bg-status-pass-bg text-status-pass border-status-pass/40',
  PASSED: 'bg-status-pass-bg text-status-pass border-status-pass/40',
  FAIL: 'bg-status-fail-bg text-status-fail border-status-fail/40',
  FAILED: 'bg-status-fail-bg text-status-fail border-status-fail/40',
  ERROR: 'bg-status-error-bg text-status-error border-status-error/40',
  RUNNING: 'bg-status-running-bg text-status-running border-status-running/40',
  SKIPPED: 'bg-status-skipped-bg text-status-skipped border-status-skipped/40',
  ACCEPTED: 'bg-status-accepted-bg text-status-accepted border-status-accepted/40',
  PASSED_WITH_EXCEPTIONS: 'bg-status-accepted-bg text-status-accepted border-status-accepted/40',
};

/** Readable text for statuses whose enum name is not a word (P2 §5.2). */
const LABELS: Record<string, string> = { PASSED_WITH_EXCEPTIONS: 'PASSED WITH EXCEPTIONS' };

const ICONS: Record<string, string> = { PASS: '✓', PASSED: '✓', FAIL: '✕', FAILED: '✕', ERROR: '!', SKIPPED: '–', ACCEPTED: '≈', PASSED_WITH_EXCEPTIONS: '≈' };

/** Run/check status: color plus text and a symbol, never color alone (CLAUDE.md, SPEC §11). */
export function StatusBadge({ status, className }: { status: string | null | undefined; className?: string }) {
  if (!status) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        STYLES[status] ?? STYLES.SKIPPED,
        className,
      )}
    >
      {status === 'RUNNING' ? (
        <span aria-hidden className="size-2 animate-pulse rounded-full bg-status-running" />
      ) : (
        <span aria-hidden>{ICONS[status] ?? '•'}</span>
      )}
      {LABELS[status] ?? status}
    </span>
  );
}
