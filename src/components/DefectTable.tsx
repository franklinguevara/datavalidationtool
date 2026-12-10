import { Difference, KeyValue, SideValue, defectTypeLabel } from '@/components/defects/values';
import { t } from '@/i18n/en';
import { keyColumnsOf, orderedRow, rowPreview, rowText, type ResultColumns } from '@/lib/defect-display';
import { formatCount } from '@/lib/format';

export { defectTypeLabel };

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

/** Static defect table for the print view (§4.3); the interactive report uses DefectExplorer. */
export function DefectTable({ defects, columns = { source: [], target: [] } }: { defects: DefectRow[]; columns?: ResultColumns }) {
  if (!defects.length) return <p className="text-sm text-muted-foreground">{t.defects.noMatch}</p>;
  const c = t.defects.col;
  const keyColumns = keyColumnsOf(defects);
  return (
    <table className="w-full border-collapse text-xs">
      <thead>
        <tr className="border-b-2 text-left">
          <th scope="col" className="py-1.5 pr-3 font-semibold">{c.type}</th>
          <th scope="col" className="py-1.5 pr-3 font-semibold">{t.defects.keyCol(keyColumns)}</th>
          <th scope="col" className="py-1.5 pr-3 font-semibold">{c.column}</th>
          <th scope="col" className="py-1.5 pr-3 font-semibold">{c.source}</th>
          <th scope="col" className="py-1.5 pr-3 font-semibold">{c.target}</th>
          <th scope="col" className="py-1.5 pr-3 font-semibold">{c.difference}</th>
          <th scope="col" className="py-1.5 pr-3 text-right font-semibold">{c.count}</th>
          <th scope="col" className="py-1.5 font-semibold">{c.status}</th>
        </tr>
      </thead>
      <tbody>
        {defects.map((d) => {
          const entries = orderedRow(d, columns);
          const row = rowText(entries);
          const preview = rowPreview(entries, keyColumns);
          return (
            <tr key={d.id} className="break-inside-avoid border-b align-top">
              <td className="py-1.5 pr-3 whitespace-nowrap">{defectTypeLabel(d.type)}</td>
              <td data-cell="name" className="py-1.5 pr-3 font-mono">
                <KeyValue keyValue={d.key} fallback={row ? <span className="break-all">{`${t.defects.fullRow}: ${row}`}</span> : t.common.none} />
              </td>
              <td data-cell="name" className="py-1.5 pr-3 font-mono">{d.column ?? t.common.none}</td>
              <td data-cell="value" className="max-w-48 py-1.5 pr-3 font-mono">
                <SideValue d={d} side="source" row={preview ?? undefined} />
              </td>
              <td data-cell="value" className="max-w-48 py-1.5 pr-3 font-mono">
                <SideValue d={d} side="target" row={preview ?? undefined} />
              </td>
              <td className="py-1.5 pr-3">
                <Difference d={d} />
              </td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{formatCount(d.count)}</td>
              <td className="py-1.5">
                {d.status === 'ACCEPTED' ? `${t.defects.accepted}${d.acceptanceReason ? `: ${d.acceptanceReason}` : ''}` : d.status === 'OPEN' ? t.defects.open : t.common.none}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
