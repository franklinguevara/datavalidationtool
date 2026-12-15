import { cn } from 'cn';
import { t } from '@/i18n/en';
import { differenceOf, differenceText, keyParts, sideCell, type DefectLike } from '@/lib/defect-display';
import { charDiff, numericDelta, visibleSegments } from '@/lib/diff-display';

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

/**
 * Text with invisible characters drawn (test report 1650, F4): spaces at the ends of the value,
 * tabs, no-break and zero-width characters. Each mark has a hidden name for screen readers.
 */
export function Visible({
  text,
  atStart = true,
  atEnd = true,
}: {
  text: string;
  atStart?: boolean;
  atEnd?: boolean;
}) {
  return (
    <>
      {visibleSegments(text, atStart, atEnd).map((seg, i) =>
        typeof seg === 'string' ? (
          seg
        ) : (
          <span key={i} title={seg.name} className="text-muted-foreground">
            <span aria-hidden>{seg.mark}</span>
            <span className="sr-only">({seg.name})</span>
          </span>
        ),
      )}
    </>
  );
}

export function RawValue({ v }: { v: string | null }) {
  if (v === null) return <NullPill />;
  if (v === '') return <span className="text-muted-foreground">{t.defects.emptyValue}</span>;
  return (
    <span className="break-all whitespace-pre-wrap">
      <Visible text={v} />
    </span>
  );
}

/**
 * One side of a VALUE_MISMATCH with the differing characters highlighted (§6.4). Numbers are not
 * character-diffed: the Difference column shows their delta instead.
 */
export function DiffValue({
  side,
  source,
  target,
}: {
  side: 'source' | 'target';
  source: string | null;
  target: string | null;
}) {
  const v = side === 'source' ? source : target;
  if (v === null || v === '' || source === null || target === null || numericDelta(source, target))
    return <RawValue v={v} />;
  const d = charDiff(source, target);
  const mid = side === 'source' ? d.source : d.target;
  return (
    <span className="break-all whitespace-pre-wrap">
      <Visible text={d.prefix} atEnd={!mid && !d.suffix} />
      {mid ? (
        <mark
          className={cn(
            'rounded-[2px] px-px text-foreground',
            side === 'source' ? 'bg-diff-source' : 'bg-diff-target',
          )}
        >
          <Visible text={mid} atStart={!d.prefix} atEnd={!d.suffix} />
        </mark>
      ) : null}
      <Visible text={d.suffix} atStart={!d.prefix && !mid} />
    </span>
  );
}

const absent = (text: string) => <span className="font-sans text-muted-foreground">{text}</span>;

/**
 * One side of any defect (test report 1650, F3): compared values (NULL badge only for SQL NULL),
 * row counts for duplicates and row-count defects, the column name for schema defects, and an
 * absence marker where the side has no row or column. `row` renders the side that holds the row.
 */
export function SideValue({
  d,
  side,
  row,
}: {
  d: DefectLike;
  side: 'source' | 'target';
  row?: React.ReactNode;
}) {
  const cell = sideCell(d, side);
  const s = t.defects.sides;
  switch (cell.kind) {
    case 'value':
      return <DiffValue side={side} source={d.sourceValue} target={d.targetValue} />;
    case 'count':
      return (
        <span className="tabular-nums">{d.type === 'DUPLICATE_KEY' ? s.rows(cell.value) : cell.value}</span>
      );
    case 'column':
      return <span>{cell.name}</span>;
    case 'row':
      return row ?? absent(s.row);
    case 'noRow':
      return absent(s.noRow);
    case 'noColumn':
      return absent(s.noColumn);
    case 'unknown':
      return absent(s.unknown);
  }
}

/** The Difference column: "+0.50 (0.4%)" for numbers, "Whitespace only" etc. for text (F4). */
export function Difference({ d }: { d: DefectLike }) {
  const diff = differenceOf(d);
  const text = differenceText(diff);
  if (!diff || !text) return null;
  if (diff.kind === 'numeric') {
    return (
      <span className="font-mono whitespace-nowrap tabular-nums">
        {diff.delta}
        {diff.percent ? <span className="text-muted-foreground"> ({diff.percent})</span> : null}
      </span>
    );
  }
  return <span>{text}</span>;
}

/**
 * The Key column (test report 1650, F8): the header names the key column, so a single key prints
 * only its value; a composite key prints `a=1, b=2` with each part kept on one line.
 */
export function KeyValue({ keyValue, fallback }: { keyValue: unknown; fallback?: React.ReactNode }) {
  const parts = keyParts(keyValue);
  if (!parts?.length) return <>{fallback ?? t.common.none}</>;
  if (parts.length === 1)
    return parts[0].value === null ? <NullPill /> : <span className="break-all">{parts[0].value}</span>;
  return (
    <span>
      {parts.map((p, i) => (
        <span key={p.name} className="whitespace-nowrap">
          {p.name}={p.value === null ? <NullPill /> : p.value}
          {i < parts.length - 1 ? ', ' : ''}
        </span>
      ))}
    </span>
  );
}
