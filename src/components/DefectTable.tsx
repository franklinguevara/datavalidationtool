import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatCount } from '@/lib/format';

export interface DefectRow {
  id: string;
  type: string;
  key: unknown;
  column: string | null;
  sourceValue: string | null;
  targetValue: string | null;
  count: number;
  row: unknown;
  /** Phase 2: shown when present (print view). */
  status?: 'OPEN' | 'ACCEPTED';
  acceptanceReason?: string | null;
}

const TYPE_LABELS: Record<string, string> = {
  SCHEMA_MISMATCH: 'Schema mismatch',
  ROW_COUNT_MISMATCH: 'Row count mismatch',
  MISSING_IN_TARGET: 'Missing in target',
  MISSING_IN_SOURCE: 'Missing in source',
  VALUE_MISMATCH: 'Value mismatch',
  DUPLICATE_KEY: 'Duplicate key',
};
export const defectTypeLabel = (t: string) => TYPE_LABELS[t] ?? t;

function Value({ v }: { v: string | null }) {
  if (v === null) return <span className="text-muted-foreground italic">NULL</span>;
  if (v === '') return <span className="text-muted-foreground italic">(empty)</span>;
  return <span className="break-all whitespace-pre-wrap">{v}</span>;
}

/** `{a: 1, b: 'x'}` → "a=1, b=x" (key columns, or the full row for keyless MISSING_* defects). */
function pairs(o: unknown): string | null {
  if (!o || typeof o !== 'object') return null;
  return Object.entries(o as Record<string, unknown>)
    .map(([k, v]) => `${k}=${v === null ? 'NULL' : String(v)}`)
    .join(', ');
}

export function DefectTable({ defects }: { defects: DefectRow[] }) {
  if (!defects.length) return <p className="text-sm text-muted-foreground">No defects match the filters.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Type</TableHead>
          <TableHead>Key</TableHead>
          <TableHead>Column</TableHead>
          <TableHead>Source value</TableHead>
          <TableHead>Target value</TableHead>
          <TableHead className="text-right">Count</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {defects.map((d) => {
          const key = pairs(d.key);
          const row = pairs(d.row);
          return (
            <TableRow key={d.id} className="align-top">
              <TableCell className="text-xs whitespace-nowrap">{defectTypeLabel(d.type)}</TableCell>
              <TableCell className="max-w-xs font-mono text-xs break-all whitespace-normal">
                {key ?? (row ? <span title="Full row">row: {row}</span> : '—')}
              </TableCell>
              <TableCell className="font-mono text-xs">{d.column ?? '—'}</TableCell>
              <TableCell className="max-w-xs font-mono text-xs whitespace-normal">
                <Value v={d.sourceValue} />
              </TableCell>
              <TableCell className="max-w-xs font-mono text-xs whitespace-normal">
                <Value v={d.targetValue} />
              </TableCell>
              <TableCell className="text-right text-xs">{formatCount(d.count)}</TableCell>
              <TableCell className="text-xs">
                {d.status === 'ACCEPTED' ? `Accepted${d.acceptanceReason ? `: ${d.acceptanceReason}` : ''}` : d.status === 'OPEN' ? 'Open' : '—'}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
