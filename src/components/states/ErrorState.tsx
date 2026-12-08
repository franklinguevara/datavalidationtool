import { AlertTriangle } from 'lucide-react';
import { cn } from 'cn';
import { t } from '@/i18n/en';

/**
 * Error panel (§6.5): what happened → why (if known) → what to do. Raw detail goes in a
 * collapsible block so the plain-language message leads.
 */
export function ErrorState({
  title,
  children,
  detail,
  action,
  className,
  tone = 'error',
}: {
  title: string;
  children?: React.ReactNode;
  detail?: string | null;
  action?: React.ReactNode;
  className?: string;
  tone?: 'error' | 'fail';
}) {
  return (
    <div
      role="alert"
      className={cn(
        'rounded-md border p-4',
        tone === 'fail' ? 'border-status-fail/40 bg-status-fail-bg' : 'border-status-error/40 bg-status-error-bg',
        className,
      )}
    >
      <div className="flex gap-3">
        <AlertTriangle className={cn('mt-0.5 size-5 shrink-0', tone === 'fail' ? 'text-status-fail' : 'text-status-error')} strokeWidth={1.75} aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="font-semibold text-foreground">{title}</p>
          {children ? <div className="text-sm text-foreground">{children}</div> : null}
          {detail ? (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{t.common.showDetails}</summary>
              <pre className="mt-2 overflow-x-auto rounded-sm bg-surface p-3 font-mono text-xs whitespace-pre-wrap text-foreground">{detail}</pre>
            </details>
          ) : null}
          {action ? <div className="pt-1">{action}</div> : null}
        </div>
      </div>
    </div>
  );
}
