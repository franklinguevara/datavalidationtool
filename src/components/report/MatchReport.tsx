import { Download } from 'lucide-react';
import { cn } from 'cn';
import { StatusBadge } from '@/components/status';
import { t } from '@/i18n/en';
import { formatCount } from '@/lib/format';
import type { ColumnTierStats, RowsByTier } from '@/lib/rules/match-stats';
import { differentRows, percent } from './matchReport';

export interface MatchReportCheck {
  checkResultId: string;
  checkName: string;
  status: string;
  rowsCompared: number | null;
  rowsIdentical: number | null;
  rowsByTier: RowsByTier | null;
  columns: ColumnTierStats[];
  matchedKeys: { kept: number; truncated: boolean; keyColumns: string[] } | null;
}

const M = t.report.match;

/** A count with its share of the total underneath ("1,204 · 99.9%"); muted when zero. */
function Cell({ n, total, tone }: { n: number | null; total: number | null; tone?: string }) {
  const p = n === null ? null : percent(n, total);
  return (
    <td className="px-4 py-2.5 text-right tabular-nums">
      <span className={cn(n ? tone : 'text-muted-foreground')}>{formatCount(n)}</span>
      {p && n ? <span className="block text-xs text-muted-foreground">{p}</span> : null}
    </td>
  );
}

/**
 * Match report (SPEC_MONITORS_AND_RULES §7.3): rows compared, identical and different by tier per check,
 * per-column counts on demand, and the matched keys CSV when the monitor kept them.
 */
export function MatchReport({
  runId,
  checks,
  canExport,
}: {
  runId: string;
  checks: MatchReportCheck[];
  canExport: boolean;
}) {
  const withStats = checks.filter((c) => c.rowsCompared !== null || c.status === 'ERROR');
  return (
    <section aria-labelledby="match-heading" className="space-y-3">
      <div>
        <h2 id="match-heading" className="text-lg font-semibold">
          {M.heading}
        </h2>
        <p className="text-sm text-muted-foreground">{M.intro}</p>
      </div>
      {withStats.every((c) => c.rowsCompared === null) ? (
        <p className="rounded-md border border-dashed bg-surface px-4 py-8 text-center text-sm text-muted-foreground">
          {M.empty}
        </p>
      ) : (
        <>
          <div className="relative overflow-x-auto rounded-md border bg-surface">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-semibold">
                    {M.col.check}
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-semibold">
                    {M.col.compared}
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-semibold">
                    {M.col.identical}
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-semibold">
                    {M.col.expected}
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-semibold">
                    {M.col.review}
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-semibold">
                    {M.col.extreme}
                  </th>
                </tr>
              </thead>
              <tbody>
                {withStats.map((c) => {
                  const total = c.rowsCompared;
                  const tiers = c.rowsByTier;
                  // Without tier rows (no rules stored), every different row is Review (A2).
                  const review = tiers ? tiers.review : differentRows(c.rowsCompared, c.rowsIdentical, null);
                  return (
                    <tr key={c.checkResultId} className="border-t align-top">
                      <th scope="row" className="px-4 py-2.5 text-left font-normal">
                        <span className="font-mono text-sm font-medium">{c.checkName}</span>
                        {c.status === 'ERROR' ? (
                          <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                            <StatusBadge status="ERROR" size="sm" /> {M.couldntRun}
                          </span>
                        ) : null}
                        {canExport && c.matchedKeys ? (
                          <span className="mt-1 block text-xs">
                            <a
                              href={`/api/runs/${runId}/matched-keys.csv?check=${c.checkResultId}`}
                              className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                              download
                            >
                              <Download className="size-3.5" aria-hidden />
                              {M.matchedKeys(c.matchedKeys.kept)}
                            </a>
                            {c.matchedKeys.truncated ? (
                              <span className="block text-muted-foreground">{M.truncated}</span>
                            ) : null}
                          </span>
                        ) : null}
                      </th>
                      <Cell n={c.rowsCompared} total={null} />
                      <Cell n={c.rowsIdentical} total={total} tone="text-status-pass" />
                      <Cell
                        n={tiers ? tiers.expected : c.rowsCompared === null ? null : 0}
                        total={total}
                        tone="text-tier-expected"
                      />
                      <Cell n={review} total={total} tone="text-tier-review" />
                      <Cell
                        n={tiers ? tiers.extreme : c.rowsCompared === null ? null : 0}
                        total={total}
                        tone="text-status-fail"
                      />
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {withStats
            .filter((c) => c.columns.length)
            .map((c) => (
              <details key={c.checkResultId} className="rounded-md border bg-surface">
                <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">
                  {M.columnsOf(c.checkName)}
                </summary>
                <div className="overflow-x-auto border-t">
                  <table className="w-full min-w-[40rem] text-sm">
                    <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-4 py-2 font-semibold">
                          {M.col.column}
                        </th>
                        <th scope="col" className="px-4 py-2 text-right font-semibold">
                          {M.col.compared}
                        </th>
                        <th scope="col" className="px-4 py-2 text-right font-semibold">
                          {M.col.identical}
                        </th>
                        <th scope="col" className="px-4 py-2 text-right font-semibold">
                          {M.col.expected}
                        </th>
                        <th scope="col" className="px-4 py-2 text-right font-semibold">
                          {M.col.review}
                        </th>
                        <th scope="col" className="px-4 py-2 text-right font-semibold">
                          {M.col.extreme}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {c.columns.map((col) => (
                        <tr key={col.column} className="border-t">
                          <th scope="row" className="px-4 py-2 text-left font-mono text-sm font-normal">
                            {col.column}
                          </th>
                          <Cell n={col.compared} total={null} />
                          <Cell n={col.identical} total={col.compared} tone="text-status-pass" />
                          <Cell n={col.expected} total={col.compared} tone="text-tier-expected" />
                          <Cell n={col.review} total={col.compared} tone="text-tier-review" />
                          <Cell n={col.extreme} total={col.compared} tone="text-status-fail" />
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            ))}
        </>
      )}
    </section>
  );
}
