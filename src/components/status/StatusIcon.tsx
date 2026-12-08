import { cn } from 'cn';
import { statusMeta } from './statusMeta';

/**
 * Status icon in its colour (§3.5, §5). Decorative by default; pass `label` when the icon stands
 * alone so assistive technology reads the status.
 */
export function StatusIcon({ status, size = 16, label, className }: { status: string | null | undefined; size?: number; label?: boolean; className?: string }) {
  const m = statusMeta(status);
  return (
    <m.Icon
      width={size}
      height={size}
      strokeWidth={1.75}
      className={cn('shrink-0', m.text, m.tone === 'running' && 'animate-pulse-soft', className)}
      aria-hidden={label ? undefined : true}
      aria-label={label ? m.label : undefined}
      role={label ? 'img' : undefined}
    />
  );
}
