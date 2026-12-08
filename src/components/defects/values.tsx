import { cn } from 'cn';
import { t } from '@/i18n/en';
import { charDiff, numericDelta } from '@/lib/diff-display';

export const defectTypeLabel = (type: string) => t.defectTypes[type] ?? type;

/** `{a: 1, b: 'x'}` → "a=1, b=x" (key columns, or the full row for keyless MISSING_* defects). */
export function pairs(o: unknown): string | null {
  if (!o || typeof o !== 'object') return null;
  return Object.entries(o as Record<string, unknown>)
    .map(([k, v]) => `${k}=${v === null ? 'NULL' : String(v)}`)
    .join(', ');
}

/** NULL as a styled pill and the empty string as "" — never confused with each other or with text (§6.4). */
export function NullPill() {
  return (
    <span className="inline-block rounded-sm border border-border-strong bg-surface-sunken px-1 font-sans text-[0.6875rem] font-semibold tracking-wide text-muted-foreground">
      {t.defects.nullValue}
    </span>
  );
}

export function RawValue({ v }: { v: string | null }) {
  if (v === null) return <NullPill />;
  if (v === '') return <span className="text-muted-foreground">{t.defects.emptyValue}</span>;
  return <span className="break-all whitespace-pre-wrap">{v}</span>;
}

/**
 * One side of a VALUE_MISMATCH with the differing characters highlighted (§6.4). Numbers are not
 * character-diffed: the Difference column shows their delta instead.
 */
export function DiffValue({ side, source, target }: { side: 'source' | 'target'; source: string | null; target: string | null }) {
  const v = side === 'source' ? source : target;
  if (v === null || v === '' || source === null || target === null || numericDelta(source, target)) return <RawValue v={v} />;
  const d = charDiff(source, target);
  const mid = side === 'source' ? d.source : d.target;
  return (
    <span className="break-all whitespace-pre-wrap">
      {d.prefix}
      {mid ? (
        <mark className={cn('rounded-[2px] px-px text-foreground', side === 'source' ? 'bg-diff-source' : 'bg-diff-target')}>
          {mid}
        </mark>
      ) : null}
      {d.suffix}
    </span>
  );
}

/** "+0.50 (0.4%)" for numeric mismatches; nothing otherwise. */
export function Delta({ source, target, type }: { source: string | null; target: string | null; type: string }) {
  if (type !== 'VALUE_MISMATCH' && type !== 'ROW_COUNT_MISMATCH') return null;
  const d = numericDelta(source, target);
  if (!d) return null;
  return (
    <span className="font-mono whitespace-nowrap tabular-nums">
      {d.delta}
      {d.percent ? <span className="text-muted-foreground"> ({d.percent})</span> : null}
    </span>
  );
}
