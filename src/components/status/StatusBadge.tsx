import { cn } from 'cn';
import { StatusIcon } from './StatusIcon';
import { statusMeta } from './statusMeta';

/**
 * Icon + text status badge (§5): colour is never the only signal. The description is the tooltip
 * (title, also exposed to assistive technology through the visible label).
 */
export function StatusBadge({ status, size = 'md', className }: { status: string | null | undefined; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const m = statusMeta(status);
  return (
    <span
      title={m.description}
      data-status={m.key}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-sm font-medium whitespace-nowrap',
        m.bg,
        m.text,
        size === 'sm' && 'px-1.5 py-0.5 text-xs',
        size === 'md' && 'px-2 py-0.5 text-xs',
        size === 'lg' && 'px-3 py-1.5 text-base font-semibold',
        className,
      )}
    >
      <StatusIcon status={status} size={size === 'lg' ? 20 : 14} />
      {m.label}
    </span>
  );
}
