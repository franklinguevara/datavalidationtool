import { cn } from 'cn';
import { diffStats, lineDiff } from '@/lib/text-diff';

/**
 * Unified line diff (version history). Added/removed lines carry a +/− sign and a screen-reader label,
 * not colour alone. Long unchanged runs collapse to a "n unchanged lines" row.
 */
export function DiffView({ before, after, label, className }: { before: string; after: string; label: string; className?: string }) {
  const d = lineDiff(before, after);
  const { added, removed } = diffStats(d);
  const CONTEXT = 3;
  const keep = d.map((l, i) => l.kind !== 'same' || d.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((x) => x.kind !== 'same'));
  const rows: React.ReactNode[] = [];
  let skipped = 0;
  d.forEach((l, i) => {
    if (!keep[i]) {
      skipped++;
      return;
    }
    if (skipped) {
      rows.push(
        <div key={`s${i}`} className="bg-surface-sunken px-3 py-0.5 text-muted-foreground italic">
          {skipped === 1 ? '1 unchanged line' : `${skipped} unchanged lines`}
        </div>,
      );
      skipped = 0;
    }
    rows.push(
      <div
        key={i}
        className={cn(
          'grid grid-cols-[3rem_3rem_1rem_minmax(0,1fr)] px-1',
          l.kind === 'added' && 'bg-status-pass-bg',
          l.kind === 'removed' && 'bg-status-fail-bg',
        )}
      >
        <span className="pr-2 text-right text-muted-foreground select-none">{l.oldLine ?? ''}</span>
        <span className="pr-2 text-right text-muted-foreground select-none">{l.newLine ?? ''}</span>
        <span aria-hidden className={cn('select-none', l.kind === 'added' && 'text-status-pass', l.kind === 'removed' && 'text-status-fail')}>
          {l.kind === 'added' ? '+' : l.kind === 'removed' ? '−' : ' '}
        </span>
        <span className="whitespace-pre-wrap break-all">
          {l.kind !== 'same' ? <span className="sr-only">{l.kind === 'added' ? 'Added: ' : 'Removed: '}</span> : null}
          {l.text}
        </span>
      </div>,
    );
  });
  if (skipped) rows.push(<div key="end" className="bg-surface-sunken px-3 py-0.5 text-muted-foreground italic">{skipped === 1 ? '1 unchanged line' : `${skipped} unchanged lines`}</div>);
  return (
    <figure className={cn('overflow-hidden rounded-md border', className)}>
      <figcaption className="flex items-center justify-between border-b bg-surface-sunken px-3 py-1.5 text-xs">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">
          +{added} −{removed}
        </span>
      </figcaption>
      {/* Scrolls when long: focusable so keyboard users can scroll it (WCAG 2.1.1). */}
      <div tabIndex={0} role="region" aria-label={label} className="max-h-[28rem] overflow-auto bg-surface font-mono text-xs leading-5 focus-visible:outline-2 focus-visible:outline-brand">{added + removed === 0 ? <p className="px-3 py-2 text-muted-foreground">No changes.</p> : rows}</div>
    </figure>
  );
}
