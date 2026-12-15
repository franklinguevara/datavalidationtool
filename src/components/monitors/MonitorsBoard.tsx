import 'server-only';
import { ArrowRight, Clock, Radar } from 'lucide-react';
import Link from 'next/link';
import { EngineTag } from '@/components/EngineTag';
import { EmptyState } from '@/components/states/EmptyState';
import { StatusBadge } from '@/components/status';
import { t } from '@/i18n/en';
import { formatDateTime, formatRelative } from '@/lib/format';
import { monitorBoard, type MonitorView } from '@/lib/repos/monitors';
import { MonitorEnabledToggle, NewMonitorLink, RunNowButton } from './MonitorActions';
import { byBoardOrder, freshnessState, monitorToInput, triggerText } from './monitor-text';
import { TierCounts } from './TierCounts';

const M = t.monitors;

/**
 * Monitors board (SPEC_MONITORS_AND_RULES §12.2): one card per monitor — route, trigger, last run with tier
 * counts, next run, freshness, enabled toggle and Run now. Failed, Needs review and Not ready first.
 * The caller has authorized `monitor:read` on the project; `canManage`/`canRun` only decide what renders.
 */
export async function MonitorsBoard({
  projectId,
  projectPath,
  timezone,
  canManage,
  canRun,
}: {
  projectId: string;
  projectPath: string;
  timezone: string;
  canManage: boolean;
  canRun: boolean;
}) {
  const now = new Date();
  const monitors = (await monitorBoard(projectId, now)).map((m) => ({ ...m, lastStatus: m.lastRun?.status ?? null })).sort(byBoardOrder);

  if (!monitors.length) {
    return (
      <EmptyState Icon={Radar} title={M.empty} action={canManage ? <NewMonitorLink projectPath={projectPath} /> : undefined}>
        {canManage ? M.emptyBody : M.emptyReader}
      </EmptyState>
    );
  }

  return (
    <div className="space-y-3">
      {/* "New monitor" lives in the workspace header (MR §12.2); the empty state repeats it. */}
      <ul className="space-y-3" aria-label={M.title}>
        {monitors.map((m) => (
          <MonitorCard key={m.id} m={m} projectPath={projectPath} timezone={timezone} now={now} canManage={canManage} canRun={canRun} />
        ))}
      </ul>
    </div>
  );
}

export const connectionName = (c: { name: string | null; label: string }) => c.name ?? c.label;

function MonitorCard({ m, projectPath, timezone, now, canManage, canRun }: { m: MonitorView; projectPath: string; timezone: string; now: Date; canManage: boolean; canRun: boolean }) {
  const href = `${projectPath}/monitors/${m.id}`;
  const fresh = freshnessState(Boolean(m.freshnessConfig), m.lastRun);
  const trigger = triggerText({ ...m, upstream: m.upstream.map((u) => ({ name: u.upstream.name, condition: u.condition })) });
  return (
    <li className="grid gap-3 rounded-md border bg-surface p-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={href} className="truncate text-base font-semibold hover:underline" aria-label={M.open(m.name)}>
            {m.name}
          </Link>
          <StatusBadge status={m.lastRun?.status ?? 'NONE'} size="sm" />
          {m.lastTiers ? <TierCounts counts={m.lastTiers} /> : null}
        </div>
        <p className="flex flex-wrap items-center gap-1.5 text-sm">
          <EngineTag engine={m.sourceConnection.engine} />
          <span>{connectionName(m.sourceConnection)}</span>
          <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
          <span className="sr-only">{t.monitors.lineage.arrow}</span>
          <EngineTag engine={m.targetConnection.engine} />
          <span>{connectionName(m.targetConnection)}</span>
        </p>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
          <div className="flex gap-1">
            <dt className="sr-only">{M.wizard.schedule}</dt>
            <dd>{trigger}</dd>
          </div>
          <div className="flex gap-1">
            <dt>{M.lastRun}:</dt>
            <dd>
              {m.lastRun ? (
                <Link href={`${projectPath}/runs/${m.lastRun.id}`} className="text-brand hover:underline" title={formatDateTime(m.lastRun.startedAt, timezone)}>
                  {formatRelative(m.lastRun.startedAt, now)}
                </Link>
              ) : (
                M.noRuns
              )}
            </dd>
          </div>
          <div className="flex gap-1">
            <dt>{M.nextRun}:</dt>
            <dd title={m.nextRun ? formatDateTime(m.nextRun, m.timezone) : undefined}>{!m.enabled ? M.paused : m.nextRun ? formatRelative(m.nextRun, now) : M.noNextRun}</dd>
          </div>
          {fresh ? (
            <div className="flex items-center gap-1">
              <dt className="sr-only">{M.settings.freshness}</dt>
              <dd className="flex items-center gap-1">
                <Clock className="size-3.5" aria-hidden />
                {M.freshness[fresh]}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
      <div className="flex items-center gap-3 md:justify-end">
        {canManage ? <MonitorEnabledToggle monitorId={m.id} name={m.name} input={monitorToInput(m)} showText /> : !m.enabled ? <span className="text-xs text-muted-foreground">{M.paused}</span> : null}
        {canRun ? <RunNowButton monitorId={m.id} name={m.name} timezone={m.timezone} runPath={`${projectPath}/runs`} /> : null}
      </div>
    </li>
  );
}
