/**
 * Horizontal stacked bars with the numbers written out (never color alone, SPEC §11). Server-renderable.
 */
export function StackedBars({
  rows,
  series,
  emptyText,
}: {
  rows: { label: string; counts: Record<string, number> }[];
  series: { key: string; label: string; className: string }[];
  emptyText: string;
}) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  const max = Math.max(1, ...rows.map((r) => series.reduce((n, s) => n + (r.counts[s.key] ?? 0), 0)));
  const used = series.filter((s) => rows.some((r) => r.counts[s.key]));
  return (
    <div className="space-y-2">
      <ul className="flex flex-wrap gap-3 text-xs" aria-label="Legend">
        {used.map((s) => (
          <li key={s.key} className="flex items-center gap-1">
            <span aria-hidden className={`inline-block size-3 rounded-sm ${s.className}`} />
            {s.label}
          </li>
        ))}
      </ul>
      <table className="w-full text-xs">
        <tbody>
          {rows.map((r) => {
            const total = used.reduce((n, s) => n + (r.counts[s.key] ?? 0), 0);
            return (
              <tr key={r.label} className="align-middle">
                <th scope="row" className="w-48 py-0.5 pr-2 text-left font-normal whitespace-nowrap">
                  {r.label}
                </th>
                <td className="py-0.5">
                  <div className="flex h-3 overflow-hidden rounded-sm bg-muted" style={{ width: `${Math.max(2, (total / max) * 100)}%` }} aria-hidden>
                    {used.map((s) =>
                      r.counts[s.key] ? <span key={s.key} className={s.className} style={{ width: `${((r.counts[s.key] ?? 0) / total) * 100}%` }} /> : null,
                    )}
                  </div>
                </td>
                <td className="w-64 py-0.5 pl-2 text-muted-foreground">
                  {used
                    .filter((s) => r.counts[s.key])
                    .map((s) => `${s.label} ${r.counts[s.key]}`)
                    .join(' · ')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
