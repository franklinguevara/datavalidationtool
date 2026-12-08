import { cn } from 'cn';
import { statusMeta } from './statusMeta';

/** Compact status mark for sparklines and legends; always paired with text or an accessible label. */
export function StatusDot({ status, label, className }: { status: string | null | undefined; label?: string; className?: string }) {
  const m = statusMeta(status);
  return (
    <span
      role="img"
      aria-label={label ?? m.label}
      title={label ?? m.label}
      className={cn('inline-block size-2.5 shrink-0 rounded-full', m.solid, m.tone === 'running' && 'animate-pulse-soft', className)}
    />
  );
}
