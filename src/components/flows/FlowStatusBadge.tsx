import { cn } from 'cn';
import { flowStatusMeta } from './flowMeta';

/** Icon + text flow status badge (FH §4.4), like StatusBadge and TierBadge. */
export function FlowStatusBadge({ status, size = 'md', className }: { status: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const m = flowStatusMeta(status);
  return (
    <span
      title={m.hint}
      data-flow-status={m.key}
      className={cn('inline-flex items-center gap-1.5 rounded-sm font-medium whitespace-nowrap', m.bg, m.text, size === 'lg' ? 'px-2.5 py-1 text-sm' : 'px-1.5 py-0.5 text-xs', className)}
    >
      <m.Icon width={size === 'lg' ? 16 : 14} height={size === 'lg' ? 16 : 14} strokeWidth={1.75} className="shrink-0" aria-hidden />
      {m.label}
    </span>
  );
}
