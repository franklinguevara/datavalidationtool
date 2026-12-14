import { TierBadge, tierCountList } from '@/components/status';
import { t } from '@/i18n/en';

/** Extreme / Review / Expected counts of a run as tier badges (icon + text); nothing when there are none. */
export function TierCounts({ counts }: { counts: { expected: number; review: number; extreme: number } }) {
  const list = tierCountList(counts);
  if (!list.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-1" role="group" aria-label={t.monitors.tiersAria(counts.extreme, counts.review, counts.expected)}>
      {list.map((x) => (
        <TierBadge key={x.tier} tier={x.tier} count={x.count} size="sm" />
      ))}
    </span>
  );
}
