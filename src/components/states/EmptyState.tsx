import type { LucideIcon } from 'lucide-react';
import { cn } from 'cn';

/**
 * Designed empty state (§6.5, §2.3): what this is, why it is empty, and the next step.
 * Illustration-free by design; an optional line icon sets the context.
 */
export function EmptyState({
  title,
  children,
  action,
  secondary,
  Icon,
  className,
}: {
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  secondary?: React.ReactNode;
  Icon?: LucideIcon;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center rounded-md border border-dashed border-border-strong bg-surface px-6 py-12 text-center', className)}>
      {Icon ? (
        <span className="mb-4 flex size-12 items-center justify-center rounded-full bg-brand-tint text-brand">
          <Icon className="size-6" strokeWidth={1.75} aria-hidden />
        </span>
      ) : null}
      <h2 className="text-lg font-semibold">{title}</h2>
      {children ? <div className="mt-2 max-w-prose text-sm text-muted-foreground">{children}</div> : null}
      {action || secondary ? (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-4">
          {action}
          {secondary}
        </div>
      ) : null}
    </div>
  );
}
