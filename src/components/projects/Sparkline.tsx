import { statusMeta } from '@/components/status';
import { t } from '@/i18n/en';

/** Last 10 run results, oldest → newest (§6.1). Bars carry status colour; the label carries the counts. */
export function Sparkline({ runs }: { runs: { id: string; status: string }[] }) {
  if (!runs.length) return <span className="text-xs text-muted-foreground">{t.projects.noHistory}</span>;
  const ordered = [...runs].reverse();
  const counts = new Map<string, number>();
  for (const r of runs) counts.set(statusMeta(r.status).label, (counts.get(statusMeta(r.status).label) ?? 0) + 1);
  const label = t.projects.history([...counts.entries()].map(([l, n]) => `${n} ${l.toLowerCase()}`).join(', '));
  return (
    <span role="img" aria-label={label} title={label} className="inline-flex h-5 items-end gap-0.5">
      {ordered.map((r) => {
        const m = statusMeta(r.status);
        const tall = m.tone === 'fail' || m.tone === 'error';
        return <span key={r.id} className={`w-1.5 rounded-[1px] ${m.solid} ${tall ? 'h-5' : m.tone === 'pass' || m.tone === 'accepted' ? 'h-3' : 'h-2'}`} />;
      })}
    </span>
  );
}
