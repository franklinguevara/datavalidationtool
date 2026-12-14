import { cn } from 'cn';
import { tierMeta } from './tierMeta';

/** Icon + text tier badge (§12.1), same shape as StatusBadge: colour is never the only signal. */
export function TierBadge({ tier, count, size = 'md', className }: { tier: string | null | undefined; count?: number; size?: 'sm' | 'md'; className?: string }) {
  const m = tierMeta(tier);
  return (
    <span
      title={m.description}
      data-tier={m.key}
      className={cn('inline-flex items-center gap-1.5 rounded-sm font-medium whitespace-nowrap', m.bg, m.text, size === 'sm' ? 'px-1.5 py-0.5 text-xs' : 'px-2 py-0.5 text-xs', className)}
    >
      <m.Icon width={14} height={14} strokeWidth={1.75} className="shrink-0" aria-hidden />
      {m.label}
      {count !== undefined ? <span className="font-semibold tabular-nums">{count.toLocaleString('en-US')}</span> : null}
    </span>
  );
}

/** Tier icon in its colour; decorative unless `label` is set. */
export function TierIcon({ tier, size = 16, label, className }: { tier: string | null | undefined; size?: number; label?: boolean; className?: string }) {
  const m = tierMeta(tier);
  return (
    <m.Icon
      width={size}
      height={size}
      strokeWidth={1.75}
      className={cn('shrink-0', m.text, className)}
      aria-hidden={label ? undefined : true}
      aria-label={label ? m.label : undefined}
      role={label ? 'img' : undefined}
    />
  );
}
