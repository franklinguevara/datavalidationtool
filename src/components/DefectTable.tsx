import { Delta, DiffValue, defectTypeLabel, pairs } from '@/components/defects/values';
import { t } from '@/i18n/en';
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
export function DefectTable({ defects }: { defects: DefectRow[] }) {
  if (!defects.length) return <p className="text-sm text-muted-foreground">{t.defects.noMatch}</p>;
  const c = t.defects.col;
  return (
    <table className="w-full border-collapse text-xs">
      <thead>
        <tr className="border-b-2 text-left">
          <th scope="col" className="py-1.5 pr-3 font-semibold">{c.type}</th>
          <th scope="col" className="py-1.5 pr-3 font-semibold">{c.key}</th>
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
          const key = pairs(d.key);
          const row = pairs(d.row);
          return (
            <tr key={d.id} className="break-inside-avoid border-b align-top">
              <td className="py-1.5 pr-3 whitespace-nowrap">{defectTypeLabel(d.type)}</td>
              <td className="max-w-48 py-1.5 pr-3 font-mono break-all">{key ?? (row ? `${t.defects.fullRow}: ${row}` : t.common.none)}</td>
              <td className="py-1.5 pr-3 font-mono">{d.column ?? t.common.none}</td>
              <td className="max-w-48 py-1.5 pr-3 font-mono">
                <DiffValue side="source" source={d.sourceValue} target={d.targetValue} />
              </td>
              <td className="max-w-48 py-1.5 pr-3 font-mono">
                <DiffValue side="target" source={d.sourceValue} target={d.targetValue} />
              </td>
              <td className="py-1.5 pr-3">
                <Delta type={d.type} source={d.sourceValue} target={d.targetValue} />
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
