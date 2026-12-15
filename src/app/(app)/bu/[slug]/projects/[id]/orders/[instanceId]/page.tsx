import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { FlowStatusBadge } from '@/components/flows/FlowStatusBadge';
import { FlowTimeline } from '@/components/flows/FlowTimeline';
import { humanMinutes, stageStateMeta } from '@/components/flows/flowMeta';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { TierBadge } from '@/components/status';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { formatDateTime } from '@/lib/format';
import { getFlowInstance } from '@/lib/repos/flow-board';
import { projectTimezone } from '@/lib/repos/projects';
import { authorize, flowInstanceScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Order' };

const O = t.flows.order;

/**
 * Order page (FH §7): header with both systems' IDs and the status, open problems, the two-lane timeline,
 * the stage detail table, value differences (links to the run report rows), history and the triage panel.
 * `flow:read`, so Report Readers see it read-only; nothing here edits.
 */
export default async function OrderPage({
  params,
}: PageProps<'/bu/[slug]/projects/[id]/orders/[instanceId]'>) {
  const { slug, id, instanceId } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'flow:read', await flowInstanceScope(instanceId)));
  if (scope.buSlug !== slug || scope.projectId !== id) notFound();
  const [o, tz] = await Promise.all([getFlowInstance(instanceId), projectTimezone(id)]);
  const projectPath = `/bu/${slug}/projects/${id}`;
  const canReport = can(actor, 'report:read', scope);
  const sys = o.flow.systems;
  const sysName = (s: string | null) => (s === 'source' ? sys.source : s === 'target' ? sys.target : '');
  const stageLabel = (sid: string | null) =>
    sid ? (o.flow.stages.find((s) => s.id === sid)?.label ?? sid) : '';
  const stageIndex = new Map(o.flow.stages.map((s) => [s.id, s]));
  const evOf = (stageId: string, system: string) =>
    o.stages.find((e) => e.stageId === stageId && e.system === system);
  const time = (iso: string | null) => (iso ? formatDateTime(iso, tz) : '—');
  const title = O.title(o.flow.entity, o.flowKey);
  const reportHref = (runId: string, checkResultId?: string) =>
    `${projectPath}/runs/${runId}${checkResultId ? `?check=${checkResultId}&q=${encodeURIComponent(o.flowKey)}` : ''}`;

  return (
    <section className="space-y-6">
      <Breadcrumbs
        items={[
          { label: t.projects.title, href: `/bu/${slug}/projects` },
          { label: scope.projectName, href: projectPath },
          { label: t.workspace.tabs.board, href: projectPath },
          { label: o.flowKey },
        ]}
      />
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-mono text-2xl font-semibold">{title}</h1>
          <FlowStatusBadge status={o.status} size="lg" />
          {o.tier !== 'MATCH' ? <TierBadge tier={o.tier} /> : null}
        </div>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <Fact label={O.flowKey} mono>
            {o.flowKey}
          </Fact>
          <Fact label={sys.source} mono>
            {o.sourceId ?? '—'}
          </Fact>
          <Fact label={sys.target} mono>
            {o.targetId ?? '—'}
          </Fact>
          {Object.entries(o.attributes).map(([k, v]) => (
            <Fact key={k} label={k}>
              {v === null ? '—' : String(v)}
            </Fact>
          ))}
          <Fact label={O.started}>{time(o.startedAt)}</Fact>
          <Fact label={O.evaluated}>{time(o.evaluatedAt)}</Fact>
          {o.closedAt ? <Fact label={O.closed}>{time(o.closedAt)}</Fact> : null}
          {o.reopenedAt ? <Fact label={O.reopened}>{time(o.reopenedAt)}</Fact> : null}
          {o.endingSource || o.endingTarget ? (
            <Fact label={t.flows.preview.endings}>
              {O.ending(sys.source, o.endingSource)}; {O.ending(sys.target, o.endingTarget)}
            </Fact>
          ) : null}
          <Fact label={O.monitor}>
            <Link href={`${projectPath}/monitors/${o.monitor.id}`} className="text-brand hover:underline">
              {o.monitor.name}
            </Link>
          </Fact>
          <Fact label={t.flows.board.flow}>
            {o.flow.definitionId ? (
              <Link
                href={`${projectPath}/flows/${o.flow.definitionId}`}
                className="text-brand hover:underline"
              >
                {o.flow.label}
              </Link>
            ) : (
              o.flow.label
            )}{' '}
            <span className="text-muted-foreground">· {t.flows.editor.versionN(o.flow.version)}</span>
          </Fact>
        </dl>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <section aria-labelledby="problems-h" className="space-y-2">
            <h2 id="problems-h" className="text-lg font-semibold">
              {O.problems}
            </h2>
            {o.problems.length ? (
              <ul className="divide-y rounded-md border bg-surface">
                {o.problems.map((p, n) => (
                  <li key={n} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-2 text-sm">
                    <TierBadge tier={p.tier} size="sm" />
                    <span className="font-medium">{p.rule ?? p.detail}</span>
                    <span className="text-muted-foreground">
                      {[stageLabel(p.stageId), sysName(p.system)].filter(Boolean).join(' · ')}
                      {p.rule ? ` · ${p.detail}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{O.noProblems}</p>
            )}
          </section>
        </div>
        <aside aria-labelledby="triage-h" className="h-fit space-y-3 rounded-md border bg-surface p-4">
          <h2 id="triage-h" className="font-semibold">
            {O.triage}
          </h2>
          {o.triage ? (
            <dl className="space-y-2 text-sm">
              <Fact label={t.flows.board.status}>{O.triageStatus[o.triage.status]}</Fact>
              <Fact label={O.owner}>{o.triage.owner?.name ?? t.flows.board.unassigned}</Fact>
              <Fact label={O.cause}>{o.triage.causeCategory ?? '—'}</Fact>
              <Fact label={O.dueAt}>{time(o.triage.dueAt)}</Fact>
              {o.triage.notes ? <Fact label={O.notes}>{o.triage.notes}</Fact> : null}
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">{O.triageNone}</p>
          )}
        </aside>
      </div>

      <div className="space-y-6">
        <section aria-labelledby="timeline-h" className="space-y-2">
          <div>
            <h2 id="timeline-h" className="text-lg font-semibold">
              {O.timeline}
            </h2>
            <p className="text-sm text-muted-foreground">{O.timelineIntro}</p>
          </div>
          <FlowTimeline
            flowKey={o.flowKey}
            systems={sys}
            stages={o.flow.stages.map((s) => ({
              id: s.id,
              label: s.label,
              withinMinutes: s.withinMinutes,
              repeatable: s.repeatable,
            }))}
            events={o.stages}
            startedAt={o.startedAt}
            until={o.evaluatedAt ?? o.closedAt}
            timezone={tz}
          />
        </section>

        <section aria-labelledby="stages-h" className="space-y-2">
          <h2 id="stages-h" className="text-lg font-semibold">
            {O.stageTable}
          </h2>
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="stages-h"
            className="overflow-x-auto rounded-md border bg-surface focus-visible:outline-2 focus-visible:outline-brand"
          >
            <table className="w-full text-sm">
              <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
                <tr>
                  {Object.values(O.columns).map((c) => (
                    <th key={c} scope="col" className="px-3 py-2 font-semibold">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {o.stages.map((e) => {
                  const m = stageStateMeta(e.state);
                  const s = stageIndex.get(e.stageId);
                  const other = evOf(e.stageId, e.system === 'source' ? 'target' : 'source');
                  const lag =
                    e.system === 'target' && e.firstAt && other?.firstAt
                      ? (new Date(e.firstAt).getTime() - new Date(other.firstAt).getTime()) / 60000
                      : null;
                  return (
                    <tr key={`${e.stageId}-${e.system}`} className="border-t align-top">
                      <th scope="row" className="px-3 py-2 text-left font-medium whitespace-nowrap">
                        {s?.label ?? e.stageId}
                      </th>
                      <td className="px-3 py-2">{sysName(e.system)}</td>
                      <td className="px-3 py-2">
                        <span className={`inline-flex items-center gap-1 ${m.text}`}>
                          <m.Icon className="size-3.5" aria-hidden />
                          {m.label}
                        </span>
                        {e.outOfOrder ? (
                          <span className="block text-xs font-medium text-status-fail">{O.outOfOrder}</span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-xs whitespace-nowrap">
                        {e.firstAt ? time(e.firstAt) : null}
                        {e.latestAt && e.latestAt !== e.firstAt ? (
                          <span className="block">→ {time(e.latestAt)}</span>
                        ) : null}
                        {e.occurrences > 1 ? (
                          <span className="block text-muted-foreground">{O.times(e.occurrences)}</span>
                        ) : null}
                        {e.dueAt && e.state !== 'DONE' ? (
                          <span
                            className={`block ${e.overdue ? 'font-medium text-status-fail' : 'text-muted-foreground'}`}
                          >
                            {O.due(time(e.dueAt))}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-xs whitespace-nowrap">
                        {lag !== null && lag > 0 ? O.lag(humanMinutes(lag)) : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {e.totals
                          ? Object.entries(e.totals)
                              .map(([k, v]) => `${k} ${v}`)
                              .join(', ')
                          : '—'}
                      </td>
                      <td className="min-w-64 px-3 py-2 text-xs">
                        {e.worstValueTier && e.worstValueTier !== 'MATCH' ? (
                          <TierBadge tier={e.worstValueTier} size="sm" />
                        ) : null}
                        {e.problems.map((p, n) => (
                          <span key={n} className="mt-1 block">
                            <TierBadge tier={p.tier} size="sm" />{' '}
                            {p.rule ? <span className="font-medium">{p.rule}: </span> : null}
                            {p.detail}
                          </span>
                        ))}
                        {!e.problems.length && !(e.worstValueTier && e.worstValueTier !== 'MATCH')
                          ? '—'
                          : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="diff-h" className="space-y-2">
          <div>
            <h2 id="diff-h" className="text-lg font-semibold">
              {O.differences}
            </h2>
            <p className="text-sm text-muted-foreground">
              {o.differencesRun ? O.differencesIntro(time(o.differencesRun.evaluatedAt)) : O.differencesNone}
            </p>
          </div>
          {o.differences.length ? (
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="diff-h"
              className="overflow-x-auto rounded-md border bg-surface focus-visible:outline-2 focus-visible:outline-brand"
            >
              <table className="w-full text-sm">
                <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      {O.diffColumns.stage}
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      {O.diffColumns.column}
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      {sys.source}
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      {sys.target}
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      {O.diffColumns.tier}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {o.differences.map((d) => (
                    <tr key={d.id} className="border-t align-top">
                      <td className="px-3 py-2">{stageLabel(d.stageId)}</td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {d.column ?? t.defectTypes[d.type as keyof typeof t.defectTypes] ?? d.type}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs break-all">{d.sourceValue ?? '—'}</td>
                      <td className="px-3 py-2 font-mono text-xs break-all">{d.targetValue ?? '—'}</td>
                      <td className="px-3 py-2 text-xs">
                        <TierBadge tier={d.tier} size="sm" />
                        {d.ruleName ? (
                          <span className="block text-muted-foreground">{d.ruleName}</span>
                        ) : null}
                        {canReport && o.differencesRun ? (
                          <Link
                            href={reportHref(o.differencesRun.id, d.checkResultId)}
                            className="mt-1 block text-brand hover:underline"
                          >
                            {O.openInReport}
                          </Link>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{O.noDifferences}</p>
          )}
        </section>

        <section aria-labelledby="history-h" className="space-y-2">
          <div>
            <h2 id="history-h" className="text-lg font-semibold">
              {O.history}
            </h2>
            <p className="text-sm text-muted-foreground">{O.historyIntro}</p>
          </div>
          <ol className="divide-y rounded-md border bg-surface">
            {o.transitions.map((tr) => (
              <li key={tr.id} className="space-y-1 px-4 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  {tr.fromStatus ? (
                    <FlowStatusBadge status={tr.fromStatus} />
                  ) : (
                    <span className="text-xs text-muted-foreground">{O.firstSeen}</span>
                  )}
                  <span aria-hidden>→</span>
                  <span className="sr-only">to</span>
                  <FlowStatusBadge status={tr.toStatus} />
                  {tr.toTier !== 'MATCH' ? <TierBadge tier={tr.toTier} size="sm" /> : null}
                  <span className="ml-auto text-xs text-muted-foreground">
                    {time(tr.evaluatedAt ?? tr.at)}
                    {tr.runId && canReport ? (
                      <>
                        {' · '}
                        <Link href={reportHref(tr.runId)} className="text-brand underline underline-offset-2">
                          {O.run}
                        </Link>
                      </>
                    ) : null}
                  </span>
                </div>
                <p>{tr.reason}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>
      <Link href={projectPath} className="text-sm font-medium text-brand hover:underline">
        ← {O.back}
      </Link>
    </section>
  );
}

function Fact({ label, mono, children }: { label: string; mono?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={mono ? 'font-mono' : undefined}>{children}</dd>
    </div>
  );
}
