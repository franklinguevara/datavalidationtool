import { cn } from 'cn';

const STYLES: Record<string, string> = {
  PASS: 'bg-green-100 text-green-800 border-green-300',
  PASSED: 'bg-green-100 text-green-800 border-green-300',
  FAIL: 'bg-red-100 text-red-800 border-red-300',
  FAILED: 'bg-red-100 text-red-800 border-red-300',
  ERROR: 'bg-amber-100 text-amber-900 border-amber-300',
  RUNNING: 'bg-blue-100 text-blue-800 border-blue-300',
  SKIPPED: 'bg-gray-100 text-gray-700 border-gray-300',
  ACCEPTED: 'bg-teal-100 text-teal-900 border-teal-300',
  PASSED_WITH_EXCEPTIONS: 'bg-teal-100 text-teal-900 border-teal-300',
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
        <span aria-hidden className="size-2 animate-pulse rounded-full bg-blue-600" />
      ) : (
        <span aria-hidden>{ICONS[status] ?? '•'}</span>
      )}
      {LABELS[status] ?? status}
    </span>
  );
}
