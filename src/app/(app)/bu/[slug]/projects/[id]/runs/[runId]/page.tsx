import { ArrowRight } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { cn } from 'cn';
import { AutoRefresh } from '@/components/AutoRefresh';
import { CheckComments } from '@/components/Comments';
import { DefectExplorer } from '@/components/defects/DefectExplorer';
import { defectTypeLabel } from '@/components/defects/values';
import { DefectTable } from '@/components/DefectTable';
import { DvtLogo } from '@/components/brand/DvtLogo';
import { EngineTag } from '@/components/EngineTag';
import { PrintButton } from '@/components/PrintButton';
import { ExportMenu } from '@/components/report/ExportMenu';
import { RunActions } from '@/components/RunActions';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { ErrorState } from '@/components/states/ErrorState';
import { TableSkeleton } from '@/components/states/Skeletons';
import {
  byAttention,
  byTier,
  readTierCounts,
  StatusBadge,
  StatusIcon,
  statusMeta,
  TierBadge,
  tierCountList,
  tierMeta,
} from '@/components/status';
import { buttonVariants } from '@/components/ui/button';
import { t } from '@/i18n/en';
import { DEFECT_TYPES } from '@/lib/compare/types';
import { formatWindow, readWindow, formatTimeOfDay } from '@/components/report/windowText';
import {
  CheckEvidencePanel,
  CheckSettings,
  EvidenceAppendix,
  Fingerprint,
} from '@/components/report/CheckEvidence';
import {
  checkFilterCounts,
  checkGroup,
  parseCheckFilter,
  type CheckFilter,
} from '@/components/report/checkFilters';
import { freshnessLine, freshnessSides } from '@/components/report/freshnessText';
import { MatchReport } from '@/components/report/MatchReport';
import { connectionTarget, ENGINE_LABELS, formatCount, formatDateTime, formatDuration } from '@/lib/format';
import { checkEvidence, type CheckEvidence } from '@/lib/runs/evidence';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { getRun, listDefects, type RunDetail } from '@/lib/repos/projects';
import { runMonitorFacts } from '@/lib/repos/reports';
import { matchReport } from '@/lib/repos/rule-sets';
import { authorize, runScope } from '@/lib/repos/scope';
import type { SnapshotConnection } from '@/lib/runs/snapshot';
import { addCounts, worstTier, zeroCounts, type StoredTierCounts, type TierCounts } from '@/lib/rules/tiers';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.report.eyebrow };

const PRINT_DEFECTS = 100;
/** listDefects returns at most 500 per call; the explorer gets every stored defect of the check. */
const CHUNK = 500;

const str = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);
/**
 * Set tier needs the decisions API (`POST /api/runs/:id/decisions`, SPEC_MONITORS_AND_RULES §8, §13),
 * which lands with MR6; until then the UI stays hidden even for actors with `defect:setTier`.
 */
const DECISIONS_API_READY = false;
type MonitorFacts = NonNullable<Awaited<ReturnType<typeof runMonitorFacts>>>;

/**
 * Tier fields (SPEC_MONITORS_AND_RULES §7.2, §11) as the report repo returns them once classification
 * lands; optional so runs recorded before rules (null) render exactly as before.
 */
type Run = RunDetail & { ruleSetName?: string | null };
type Result = RunDetail['results'][number] & { tierCounts?: unknown };
type Initial = { type?: string; column?: string; q?: string; status?: string; tier?: string };

const countsOf = (r: Result): StoredTierCounts | null => readTierCounts(r.tierCounts);
const asFilterable = (r: Result) => ({ rawStatus: r.rawStatus, tierCounts: countsOf(r) });
/** A check's worst tier; couldn't-run checks have none. */
const checkTier = (r: Result) => (r.rawStatus === 'ERROR' ? null : worstTier(countsOf(r) ?? zeroCounts()));
/** A check's worst tier as the rules classified it, before analyst acceptances (`tierCounts.raw`). */
const rawCheckTier = (r: Result) =>
  r.rawStatus === 'ERROR' ? null : worstTier(countsOf(r)?.raw ?? zeroCounts());
/** Every check that ran has tier counts (D-122); runs whose checks all failed to run have none. */
const isClassified = (run: Run) => (run.results as Result[]).some((r) => countsOf(r) !== null);
const TIER_RUN_STATUSES = new Set(['FAILED', 'NEEDS_REVIEW', 'PASSED_WITH_EXCEPTIONS', 'PASSED']);
/** §12.5 failing order: Extreme → couldn't run → Review → Expected → Match. */
const tierRank = (r: Result) => (r.rawStatus === 'ERROR' ? 0.5 : byTier(checkTier(r), 'EXTREME'));

/** Run report — the most important screen (DESIGN_SPEC §6.4). */
export default async function RunReportPage({
  params,
  searchParams,
}: PageProps<'/bu/[slug]/projects/[id]/runs/[runId]'>) {
  const { slug, id, runId } = await params;
  const sp = await searchParams;
  const { actor } = await pageActor();
  // Scope from the run itself (P2 §4 rule 2); the URL's BU and project must match it. This runs
  // before any Suspense boundary so out-of-reach runs answer a real 404 (D-080, D-086).
  const scope = await guard(async () => authorize(actor, 'report:read', await runScope(runId)));
  if (scope.projectId !== id || scope.buSlug !== slug) notFound();
  const run: Run | null = await getRun(scope.runId);
  if (!run) notFound();
  const classified = isClassified(run);
  const canExport = can(actor, 'report:export', scope);
  const tz = run.project.timezone;
  const print = str(sp.print) === '1' && canExport;
  const view = !print && str(sp.view) === 'match' ? 'match' : 'differences';
  const facts = await runMonitorFacts(scope.runId);
  const checkFilter = classified && !print ? parseCheckFilter(str(sp.checks)) : null;

  // Failed → couldn't run → accepted → passed (§6.4), then by name.
  // Classified runs: Extreme → couldn't run → Review → Expected → Match (§12.5).
  const results = [...(run.results as Result[])].sort(
    (a, b) =>
      (classified ? tierRank(a) - tierRank(b) : byAttention(a.status, b.status)) ||
      a.checkName.localeCompare(b.checkName),
  );
  /** Each check as run (test report 1650, F9, F10), in the project's check order. */
  const evidence = (run.snapshot?.checks ?? []).map(checkEvidence);
  const evidenceOf = new Map(evidence.map((ev) => [ev.name, ev]));
  const filterCounts = classified ? checkFilterCounts(results.map(asFilterable)) : [];
  const listed = checkFilter ? results.filter((r) => checkGroup(asFilterable(r)) === checkFilter) : results;
  const selected =
    results.find((r) => r.id === str(sp.check)) ??
    (classified ? results.find((r) => checkTier(r) !== 'MATCH') : results.find((r) => r.status !== 'PASS')) ??
    null;
  const canSignOff = can(actor, 'report:signOff', scope);
  // Revoke: the signer, or whoever manages the BU (D-070).
  const canRevoke =
    Boolean(run.signOff) &&
    canSignOff &&
    (run.signOff?.signedById === actor.user?.id || can(actor, 'member:updateRole', scope));

  const projectPath = `/bu/${slug}/projects/${id}`;
  const base = `${projectPath}/runs/${run.id}`;
  const started = formatDateTime(run.startedAt, tz);

  return (
    <article className="space-y-8">
      <AutoRefresh active={!print && run.status === 'RUNNING'} />
      <Breadcrumbs
        items={[
          { label: run.project.bu.name, href: `/bu/${slug}/projects` },
          { label: run.project.name, href: projectPath },
          { label: started },
        ]}
      />

      {print ? <PrintHeader project={run.project.name} started={started} /> : null}

      <VerdictBanner run={run} started={started} facts={facts}>
        {print ? (
          <div className="flex flex-wrap gap-2 print:hidden">
            <PrintButton />
            <Link href={base} className={buttonVariants({ variant: 'outline' })}>
              {t.report.backToReport}
            </Link>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            {canExport ? <ExportMenu runId={run.id} printHref={`${base}?print=1`} /> : null}
            <RunActions
              runId={run.id}
              status={run.status}
              signedOff={Boolean(run.signOff)}
              canSignOff={canSignOff}
              canRevoke={canRevoke}
              canDelete={can(actor, 'report:delete', scope)}
              afterDelete={projectPath}
              when={started}
            />
          </div>
        )}
      </VerdictBanner>

      <Connections source={run.snapshot?.source ?? null} target={run.snapshot?.target ?? null} tz={tz} />

      {!print && results.length ? <ReportViews base={base} view={view} /> : null}

      {view === 'match' ? (
        <MatchReport runId={run.id} checks={await matchReport(run.id)} canExport={canExport} />
      ) : (
        <>
          <section aria-labelledby="checks-heading" className="space-y-3">
            <div>
              <h2 id="checks-heading" className="text-lg font-semibold">
                {t.report.checksHeading}
              </h2>
              {!print && results.length > 1 ? (
                <p className="text-sm text-muted-foreground">
                  {classified ? t.tiers.checksCaption : t.report.checksCaption}
                </p>
              ) : null}
            </div>
            {!print && filterCounts.length > 1 ? (
              <CheckFilters base={base} active={checkFilter} counts={filterCounts} total={results.length} />
            ) : null}
            {results.length === 0 ? (
              <p className="rounded-md border border-dashed bg-surface px-4 py-8 text-center text-sm text-muted-foreground">
                {run.status === 'RUNNING' ? t.report.noChecksYet : t.report.noChecks}
              </p>
            ) : listed.length === 0 ? (
              <p className="rounded-md border border-dashed bg-surface px-4 py-6 text-center text-sm text-muted-foreground">
                {t.report.noChecksInFilter}
              </p>
            ) : (
              <CheckSummary
                classified={classified}
                results={listed}
                evidenceOf={evidenceOf}
                selectedId={print ? null : (selected?.id ?? null)}
                hrefFor={(checkId) =>
                  `${base}?${checkFilter ? `checks=${checkFilter}&` : ''}check=${checkId}#check-detail`
                }
                linked={!print}
              />
            )}
          </section>

          {print ? (
            <Suspense fallback={<TableSkeleton />}>
              <PrintDetails
                runId={run.id}
                results={results.filter((r) => r.status !== 'PASS')}
                evidenceOf={evidenceOf}
              />
              <p className="text-xs text-muted-foreground">
                {t.report.printed(formatDateTime(new Date(), tz), PRINT_DEFECTS)}
              </p>
              {evidence.length ? <EvidenceAppendix checks={evidence} /> : null}
            </Suspense>
          ) : selected ? (
            <section
              id="check-detail"
              aria-labelledby="check-detail-heading"
              className="scroll-mt-20 space-y-4"
            >
              <div className="flex flex-wrap items-center gap-3">
                <h2 id="check-detail-heading" className="font-mono text-lg font-semibold">
                  {selected.checkName}
                </h2>
                {/* Classified: the count chips (worst first) carry the worst tier; the plain badge only when there are none (Match). */}
                {classified && checkTier(selected) ? (
                  countsOf(selected) && tierCountList(countsOf(selected)!).length ? (
                    <TierCountChips counts={countsOf(selected)!} />
                  ) : (
                    <TierBadge tier={checkTier(selected)} />
                  )
                ) : (
                  <StatusBadge status={selected.status} />
                )}
                {classified && rawCheckTier(selected) && rawCheckTier(selected) !== checkTier(selected) ? (
                  <span className="text-sm text-muted-foreground">
                    {t.report.originally(tierMeta(rawCheckTier(selected)).label)}
                  </span>
                ) : null}
                {!classified && selected.rawStatus !== selected.status ? (
                  <span className="text-sm text-muted-foreground">
                    {t.report.originally(statusMeta(selected.rawStatus).label)}
                  </span>
                ) : null}
              </div>
              {evidenceOf.get(selected.checkName) ? (
                <CheckEvidencePanel ev={evidenceOf.get(selected.checkName)!} />
              ) : null}
              <CheckDetail
                runId={run.id}
                result={selected}
                canAccept={can(actor, 'defect:accept', scope)}
                canComment={can(actor, 'defect:comment', scope)}
                finished={run.status !== 'RUNNING'}
                classified={classified}
                canSetTier={DECISIONS_API_READY && can(actor, 'defect:setTier', scope)}
                initial={{
                  type: str(sp.type),
                  column: str(sp.column),
                  q: str(sp.q),
                  status: str(sp.status),
                  tier: str(sp.tier),
                }}
              />
            </section>
          ) : null}
        </>
      )}
    </article>
  );
}

function runTierCounts(run: Run): TierCounts {
  return (run.results as Result[]).reduce<TierCounts>(
    (acc, r) => addCounts(acc, countsOf(r) ?? zeroCounts()),
    zeroCounts(),
  );
}

function verdictText(run: Run): { heading: string; summary: string } {
  const shown = run.status;
  if (isClassified(run) && TIER_RUN_STATUSES.has(shown)) {
    // Classified (A3): the heading follows the tier status; the summary gives the tier counts.
    const c = runTierCounts(run);
    const total = run.checksTotal ?? run.results.length;
    const summary = t.tiers.bannerSummary(t.tiers.summary(c.extreme, c.review, c.expected), total);
    const v = t.tiers.verdict;
    switch (shown) {
      case 'FAILED':
        return { heading: v.FAILED(c.extreme), summary };
      case 'NEEDS_REVIEW':
        return { heading: v.NEEDS_REVIEW(c.review), summary };
      case 'PASSED_WITH_EXCEPTIONS':
        return { heading: v.PASSED_WITH_EXCEPTIONS, summary };
      case 'PASSED':
        return { heading: v.PASSED, summary: t.report.summaryPassed(total) };
    }
  }
  const accepted = run.results.reduce((n, r) => n + (r.defectsAccepted ?? 0), 0);
  const total = run.checksTotal ?? run.results.length;
  const v = t.report.verdict;
  switch (run.status) {
    case 'PASSED':
      return { heading: v.PASSED, summary: t.report.summaryPassed(total) };
    case 'PASSED_WITH_EXCEPTIONS':
      return {
        heading: v.PASSED_WITH_EXCEPTIONS,
        summary: t.report.summary(run.defectsTotal ?? 0, accepted),
      };
    case 'FAILED':
    case 'NEEDS_REVIEW':
      return {
        heading: v.FAILED(run.checksFailed ?? 0, total),
        summary: t.report.summary(run.defectsTotal ?? 0, accepted),
      };
    case 'ERROR':
      return { heading: v.ERROR(run.checksErrored || total, total), summary: t.report.summaryErrored };
    case 'RUNNING':
      return { heading: v.RUNNING, summary: t.report.progress(run.results.length, total) };
    case 'SKIPPED':
      return { heading: v.SKIPPED, summary: run.statusReason ?? t.report.summarySkipped };
    case 'NOT_READY':
      return { heading: v.NOT_READY, summary: run.statusReason ?? t.report.summaryNotReady };
  }
}

const BORDER: Record<string, string> = {
  pass: 'border-l-status-pass',
  fail: 'border-l-status-fail',
  error: 'border-l-status-error',
  running: 'border-l-status-running',
  accepted: 'border-l-status-accepted',
  skipped: 'border-l-status-skipped',
  expected: 'border-l-tier-expected',
  review: 'border-l-tier-review',
};

/** §6.4 verdict banner: big status, one-sentence outcome, run facts, sign-off, actions. */
function VerdictBanner({
  run,
  started,
  facts,
  children,
}: {
  run: Run;
  started: string;
  facts: MonitorFacts | null;
  children: React.ReactNode;
}) {
  const shown = run.status;
  const classified = isClassified(run);
  const m = statusMeta(shown);
  const tiers = classified ? runTierCounts(run) : null;
  /** Monitor time window (§2.4, §12.5); hidden for runs without one. */
  const runWindow = readWindow(run);
  const { heading, summary } = verdictText(run);
  const total = run.checksTotal ?? run.results.length;
  /** Freshness (§2.5, §12.5): on which attempt the data was ready, from the run's snapshot and attempts. */
  const freshnessCfg = run.snapshot?.monitor?.freshness ?? null;
  const fresh = freshnessLine({
    configured: Boolean(freshnessCfg),
    sides: freshnessSides(freshnessCfg),
    attempts: facts?.freshnessAttempts ?? 0,
    status: run.status,
    readyAt: facts?.freshnessReadyAt ?? null,
  });
  const F = t.report.freshness;
  const freshText = fresh
    ? fresh.kind === 'ready' && fresh.readyAt
      ? F.readyAt(F.sides(fresh.sides.length ? fresh.sides : ['target']), formatTimeOfDay(fresh.readyAt, run.project.timezone), fresh.attempts)
      : F[fresh.kind](F.sides(fresh.sides.length ? fresh.sides : ['target']), fresh.attempts)
    : null;
  const monitorName = facts?.monitor?.name ?? null;
  const factCount = 5 + (runWindow ? 1 : 0) + (freshText ? 1 : 0) + (monitorName ? 1 : 0);
  const pct = total ? Math.round((run.results.length / total) * 100) : 0;
  return (
    <section
      aria-labelledby="verdict"
      className={cn('overflow-hidden rounded-lg border border-l-4 bg-surface', BORDER[m.tone])}
    >
      <div className="flex flex-col gap-6 p-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 gap-4">
          <span className={cn('flex size-12 shrink-0 items-center justify-center rounded-full', m.bg)}>
            <StatusIcon status={shown} size={28} />
          </span>
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium text-muted-foreground">
              {t.report.title(run.project.name)} · <span className={m.text}>{m.label}</span>
              {/* Analyst acceptances move differences to Expected: say what the rules alone decided. */}
              {run.rawStatus !== run.status ? (
                <span> · {t.report.originally(statusMeta(run.rawStatus).label)}</span>
              ) : null}
            </p>
            <h1 id="verdict" className="text-2xl font-semibold text-balance">
              {heading}
            </h1>
            <p className="text-muted-foreground">{summary}</p>
          </div>
        </div>
        <div className="shrink-0">{children}</div>
      </div>
      {run.status === 'RUNNING' ? (
        <div className="px-6 pb-4">
          <div
            role="progressbar"
            aria-label={t.report.progress(run.results.length, total)}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={run.results.length}
            className="relative h-2 overflow-hidden rounded-full bg-status-running-bg"
          >
            <div
              className="h-full rounded-full bg-status-running transition-[width] duration-300"
              style={{ width: `${Math.max(pct, 4)}%` }}
            />
          </div>
          <p className="mt-2 text-xs text-muted-foreground" aria-live="polite">
            {t.report.refreshing}
          </p>
        </div>
      ) : null}
      {run.statusReason && run.status === 'ERROR' && !run.checksErrored ? (
        // The run failed before any check (e.g. a connection); errored checks explain themselves below.
        <div className="px-6 pb-4">
          <ErrorState title={run.statusReason} />
        </div>
      ) : null}
      <dl
        className={cn(
          'grid grid-cols-2 gap-x-6 gap-y-3 border-t bg-surface-sunken/60 px-6 py-4 text-sm sm:grid-cols-3',
          factCount > 6 ? 'lg:grid-cols-4' : factCount === 6 ? 'lg:grid-cols-6' : 'lg:grid-cols-5',
        )}
      >
        {monitorName ? <Fact label={t.report.monitorFact}>{monitorName}</Fact> : null}
        <Fact label={t.report.started}>{started}</Fact>
        <Fact label={t.report.duration}>
          {run.status === 'RUNNING' ? statusMeta('RUNNING').label : formatDuration(run.durationMs)}
        </Fact>
        <Fact label={t.report.trigger}>
          {run.trigger === 'MANUAL' ? t.report.manual : t.report.scheduled}
        </Fact>
        {runWindow ? (
          <Fact label={t.runWindow.fact}>{formatWindow(runWindow, run.project.timezone)}</Fact>
        ) : null}
        {freshText ? <Fact label={F.fact}>{freshText}</Fact> : null}
        <Fact label={t.report.signOff}>
          {run.signOff ? (
            <span className="text-status-pass">
              {t.report.signedOff(
                run.signOff.signedBy.replace(/\s*<.*>$/, ''),
                formatDateTime(run.signOff.signedAt, run.project.timezone),
              )}
            </span>
          ) : (
            t.report.notSignedOff
          )}
        </Fact>
        <Fact label={t.tiers.rulesFact}>
          {classified ? (
            run.ruleSetName ? (
              <span className="font-mono font-medium break-words">{run.ruleSetName}</span>
            ) : (
              t.tiers.noRuleSet
            )
          ) : run.status === 'RUNNING' ? (
            t.common.none
          ) : (
            <span title={t.tiers.notClassified}>
              <StatusBadge status="NOT_CLASSIFIED" size="sm" />
            </span>
          )}
        </Fact>
      </dl>
      {run.signOff?.note ? (
        <p className="border-t px-6 py-3 text-sm whitespace-pre-wrap">“{run.signOff.note}”</p>
      ) : null}
      {tiers ? (
        // Classified: differences by tier, worst first (§12.5), next to the check and error counts.
        <dl
          className="grid grid-cols-3 divide-x border-t text-center sm:grid-cols-6"
          aria-label={t.tiers.countsFact}
        >
          <Count label={t.report.checksHeading} value={run.checksTotal} />
          <Count label={t.tiers.EXTREME.label} value={tiers.extreme} tone="text-status-fail" />
          <Count label={t.tiers.REVIEW.label} value={tiers.review} tone="text-tier-review" />
          <Count label={t.tiers.EXPECTED.label} value={tiers.expected} tone="text-tier-expected" />
          <Count label={statusMeta('ERROR').label} value={run.checksErrored} tone="text-status-error" />
          <Count label={t.report.col.defects} value={run.defectsTotal} />
        </dl>
      ) : (
        <dl className="grid grid-cols-3 divide-x border-t text-center sm:grid-cols-5">
          <Count label={t.report.checksHeading} value={run.checksTotal} />
          <Count label={statusMeta('PASS').label} value={run.checksPassed} tone="text-status-pass" />
          <Count label={statusMeta('FAIL').label} value={run.checksFailed} tone="text-status-fail" />
          <Count label={statusMeta('ERROR').label} value={run.checksErrored} tone="text-status-error" />
          <Count label={t.report.col.defects} value={run.defectsTotal} />
        </dl>
      )}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function Count({ label, value, tone }: { label: string; value: number | null; tone?: string }) {
  return (
    <div className="px-3 py-3">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={cn('text-xl font-semibold tabular-nums', value ? tone : undefined)}>
        {formatCount(value)}
      </dd>
    </div>
  );
}

function Connections({
  source,
  target,
  tz,
}: {
  source: SnapshotConnection | null;
  target: SnapshotConnection | null;
  tz: string;
}) {
  const card = (label: string, c: SnapshotConnection | null) => (
    <div className="min-w-0 flex-1 rounded-md border bg-surface px-4 py-3">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {c ? (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <EngineTag engine={c.engine} />
          <span className="truncate font-medium">{c.label}</span>
          <span className="sr-only">{ENGINE_LABELS[c.engine] ?? c.engine}</span>
          <span className="truncate font-mono text-xs text-muted-foreground">
            {/* The user the run connected as (F11): shows the read-only account was used. */}
            {c.username ? `${c.username}@` : ''}
            {connectionTarget(c)}
            {c.connectionType === 'SSH_TUNNEL' && c.sshHost ? ` · ${t.report.viaSsh(c.sshHost)}` : ''}
          </span>
        </div>
      ) : (
        <p className="mt-1">{t.common.none}</p>
      )}
      {c?.checksFile ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {t.report.evidence.checksFile}{' '}
          <span className="font-mono text-foreground">{c.checksFile.name ?? t.common.none}</span>
          {c.checksFile.uploadedAt
            ? `, ${t.report.evidence.uploaded(formatDateTime(new Date(c.checksFile.uploadedAt), tz))}`
            : ''}
          <br />
          <Fingerprint value={c.checksFile.sha256} />
        </p>
      ) : null}
    </div>
  );
  return (
    <div className="flex flex-col items-stretch gap-2 md:flex-row md:items-center">
      {card(t.report.source, source)}
      <ArrowRight
        className="mx-auto size-5 shrink-0 rotate-90 text-subtle-foreground md:rotate-0"
        aria-hidden
      />
      {card(t.report.target, target)}
    </div>
  );
}

/** §6.4 check summary: failing first; each row links to its detail on the same page. */
const tierCountsText = (c: TierCounts) => t.tiers.summary(c.extreme, c.review, c.expected);

/** Per-check tier counts as small badges, worst first; nothing when every value matched. */
function TierCountChips({ counts }: { counts: TierCounts }) {
  const list = tierCountList(counts);
  if (!list.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {list.map(({ tier, count }) => (
        <li key={tier}>
          <TierBadge tier={tier} count={count} size="sm" />
        </li>
      ))}
    </ul>
  );
}

function CheckSummary({
  classified,
  results,
  evidenceOf,
  selectedId,
  hrefFor,
  linked,
}: {
  classified: boolean;
  results: Result[];
  evidenceOf: Map<string, CheckEvidence>;
  selectedId: string | null;
  hrefFor: (id: string) => string;
  linked: boolean;
}) {
  const c = t.report.col;
  return (
    <div className="relative overflow-x-auto rounded-md border bg-surface">
      <table className="w-full min-w-[44rem] text-sm">
        <thead className="bg-surface-sunken text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-semibold">
              {c.check}
            </th>
            <th scope="col" className="px-4 py-2.5 font-semibold">
              {classified ? t.tiers.col : c.status}
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-semibold">
              {c.sourceRows}
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-semibold">
              {c.targetRows}
            </th>
            <th scope="col" className="px-4 py-2.5 font-semibold">
              {c.defects}
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-semibold">
              {c.duration}
            </th>
          </tr>
        </thead>
        <tbody>
          {results.map((r) => {
            const active = r.id === selectedId;
            const rowMismatch =
              r.sourceRowCount !== null && r.targetRowCount !== null && r.sourceRowCount !== r.targetRowCount;
            // A keyless single-row result is an aggregate: "1 row" says little next to keyed checks (F12).
            const aggregate =
              evidenceOf.get(r.checkName)?.keyColumns.length === 0 &&
              r.sourceRowCount === 1 &&
              r.targetRowCount === 1;
            const rows = (n: number | null) => (
              <>
                {formatCount(n)}
                {aggregate ? (
                  <span className="text-xs font-normal text-muted-foreground"> {t.report.aggregate}</span>
                ) : null}
              </>
            );
            return (
              <tr
                key={r.id}
                className={cn('border-t', active ? 'bg-brand-tint' : 'hover:bg-surface-sunken/60')}
              >
                <th scope="row" className="relative px-4 py-2.5 text-left font-normal">
                  {active ? (
                    <span aria-hidden className="absolute inset-y-1.5 left-0 w-1 rounded-r-sm bg-brand" />
                  ) : null}
                  {linked ? (
                    <Link
                      href={hrefFor(r.id)}
                      aria-current={active || undefined}
                      className="font-mono text-sm font-medium text-brand hover:underline"
                    >
                      {r.checkName}
                    </Link>
                  ) : (
                    <span className="font-mono text-sm">{r.checkName}</span>
                  )}
                  {evidenceOf.get(r.checkName)?.description ? (
                    <span className="block text-xs text-muted-foreground">
                      {evidenceOf.get(r.checkName)!.description}
                    </span>
                  ) : null}
                </th>
                <td className="px-4 py-2.5">
                  {classified && checkTier(r) ? (
                    // Worst tier, then the per-tier counts as one short line (one column keeps the table on A4: F7).
                    <>
                      <TierBadge tier={checkTier(r)} />
                      {countsOf(r) && tierCountList(countsOf(r)!).length ? (
                        <span className="mt-1 block text-xs text-muted-foreground tabular-nums">
                          {tierCountsText(countsOf(r)!)}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <StatusBadge status={r.status} />
                  )}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">{rows(r.sourceRowCount)}</td>
                <td
                  className={cn(
                    'px-4 py-2.5 text-right tabular-nums',
                    rowMismatch && 'font-semibold text-status-fail',
                  )}
                >
                  {rows(r.targetRowCount)}
                </td>
                <td className="px-4 py-2.5">
                  {r.defectCount === 0 ? (
                    <span className="text-muted-foreground">{t.common.none}</span>
                  ) : (
                    <ul className="flex flex-wrap gap-1.5">
                      {DEFECT_TYPES.filter((ty) => r.defectSummary[ty]).map((ty) => (
                        <li
                          key={ty}
                          className="rounded-sm bg-surface-sunken px-1.5 py-0.5 text-xs whitespace-nowrap"
                        >
                          {defectTypeLabel(ty)}{' '}
                          <span className="font-semibold tabular-nums">
                            {formatCount(r.defectSummary[ty])}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="px-4 py-2.5 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                  {r.sourceDurationMs === null && r.targetDurationMs === null
                    ? t.common.none
                    : formatDuration(Math.max(r.sourceDurationMs ?? 0, r.targetDurationMs ?? 0))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CheckDetail({
  runId,
  result,
  canAccept,
  canComment,
  finished,
  classified,
  canSetTier,
  initial,
}: {
  runId: string;
  result: Result;
  canAccept: boolean;
  canComment: boolean;
  finished: boolean;
  classified: boolean;
  canSetTier: boolean;
  initial: Initial;
}) {
  if (result.rawStatus === 'ERROR') {
    const side =
      t.report.errorSide[(result.errorSide ?? 'COMPARE') as keyof typeof t.report.errorSide] ??
      t.report.errorSide.COMPARE;
    return (
      <>
        <ErrorState title={t.report.errorTitle(side)} detail={result.errorMessage}>
          <p>{plainError(result.errorMessage)}</p>
          <p className="mt-1 text-muted-foreground">{t.report.errorHint}</p>
        </ErrorState>
        <CheckComments checkResultId={result.id} checkName={result.checkName} canComment={canComment} />
      </>
    );
  }
  if (result.rawStatus === 'PASS') {
    return (
      <>
        <p className="flex items-center gap-2 text-sm">
          <StatusIcon status="PASS" />
          {t.report.checkPassed}
        </p>
        <CheckComments checkResultId={result.id} checkName={result.checkName} canComment={canComment} />
      </>
    );
  }
  return (
    <>
      {(result.defectsAccepted ?? 0) > 0 && result.defectsAccepted === result.defectCount ? (
        <p className="flex items-center gap-2 text-sm">
          <StatusIcon status="ACCEPTED" />
          {t.report.checkAccepted(result.defectsAccepted ?? 0)}
        </p>
      ) : null}
      {result.defectsStored < result.defectCount ? (
        <p
          role="status"
          className="rounded-md border border-status-warning/40 bg-status-warning-bg px-4 py-3 text-sm text-foreground"
        >
          {t.defects.capped(result.defectsStored, result.defectCount)}
        </p>
      ) : null}
      <Suspense fallback={<TableSkeleton rows={8} columns={7} />}>
        <DefectsLoader
          runId={runId}
          result={result}
          canAccept={canAccept}
          canComment={canComment}
          finished={finished}
          classified={classified}
          canSetTier={canSetTier}
          initial={initial}
        />
      </Suspense>
    </>
  );
}

async function DefectsLoader(props: {
  runId: string;
  result: Result;
  canAccept: boolean;
  canComment: boolean;
  finished: boolean;
  classified: boolean;
  canSetTier: boolean;
  initial: Initial;
}) {
  const { runId, result } = props;
  const defects: Awaited<ReturnType<typeof listDefects>>['defects'] = [];
  for (let page = 1; ; page++) {
    const r = await listDefects(runId, result.id, { page, pageSize: CHUNK });
    defects.push(...r.defects);
    if (r.defects.length < CHUNK || defects.length >= r.total) break;
  }
  return (
    <DefectExplorer
      runId={runId}
      checkResultId={result.id}
      checkName={result.checkName}
      columns={{ source: result.sourceColumns, target: result.targetColumns }}
      defects={defects}
      canAccept={props.canAccept}
      canComment={props.canComment}
      finished={props.finished}
      classified={props.classified}
      canSetTier={props.canSetTier}
      initial={props.initial}
    />
  );
}

async function PrintDetails({
  runId,
  results,
  evidenceOf,
}: {
  runId: string;
  results: Result[];
  evidenceOf: Map<string, CheckEvidence>;
}) {
  const details = await Promise.all(
    results.map(async (r) => ({
      r,
      defects:
        r.rawStatus !== 'PASS' && r.rawStatus !== 'ERROR'
          ? (await listDefects(runId, r.id, { pageSize: PRINT_DEFECTS })).defects
          : [],
    })),
  );
  return (
    <>
      {details.map(({ r, defects }) => (
        <section key={r.id} className="space-y-2 break-inside-avoid-page">
          <h2 className="flex items-center gap-3 text-base font-semibold">
            <span className="font-mono">{r.checkName}</span> <StatusBadge status={r.status} />
          </h2>
          {evidenceOf.get(r.checkName)?.description ? (
            <p className="text-sm">{evidenceOf.get(r.checkName)!.description}</p>
          ) : null}
          {evidenceOf.get(r.checkName) ? (
            <CheckSettings ev={evidenceOf.get(r.checkName)!} className="text-xs" />
          ) : null}
          {r.rawStatus === 'ERROR' ? (
            <p className="text-sm whitespace-pre-wrap">{r.errorMessage ?? t.common.none}</p>
          ) : (
            <>
              {defects.length < r.defectCount ? (
                <p className="text-xs text-muted-foreground">
                  {t.report.firstDefects(defects.length, r.defectCount)}
                </p>
              ) : null}
              <DefectTable defects={defects} columns={{ source: r.sourceColumns, target: r.targetColumns }} />
            </>
          )}
        </section>
      ))}
    </>
  );
}

/** §4.3 print header: blue DVT wordmark, report title, project, run time with timezone. */
function PrintHeader({ project, started }: { project: string; started: string }) {
  return (
    <header className="flex items-end justify-between gap-6 border-b pb-4">
      <DvtLogo size={32} tone="onLight" />
      <div className="text-right text-sm">
        <p className="font-semibold">{t.report.title(project)}</p>
        <p className="text-muted-foreground">{started}</p>
      </div>
    </header>
  );
}

/** Run engine messages read "connection failed: target: Connection refused: …"; lead with the plain part. */
function plainError(message: string | null): string {
  if (!message) return t.common.none;
  const parts = message.split(/:\s+/);
  const plain = parts.length > 2 ? parts.slice(2).join(': ') : message;
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

/** Differences (default) | Match report (§7.3): plain links, so each view has its own URL. */
function ReportViews({ base, view }: { base: string; view: 'differences' | 'match' }) {
  const V = t.report.views;
  const tab = (key: 'differences' | 'match', label: string, href: string) => (
    <Link
      href={href}
      aria-current={view === key ? 'page' : undefined}
      className={cn(
        'relative -mb-px inline-flex h-10 items-center border-b-2 px-3 text-sm font-medium whitespace-nowrap transition-colors',
        view === key
          ? 'border-brand text-foreground'
          : 'border-transparent text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label={V.label} className="flex gap-1 border-b print:hidden">
      {tab('differences', V.differences, base)}
      {tab('match', V.match, `${base}?view=match`)}
    </nav>
  );
}

/** Check table filters by group, failing order (§12.5); links keep the filter in the URL. */
function CheckFilters({
  base,
  active,
  counts,
  total,
}: {
  base: string;
  active: CheckFilter | null;
  counts: { filter: CheckFilter; count: number }[];
  total: number;
}) {
  const chip = (key: string, label: React.ReactNode, count: number, href: string, on: boolean) => (
    <li key={key}>
      <Link
        href={href}
        aria-current={on ? 'true' : undefined}
        scroll={false}
        className={cn(
          'inline-flex h-8 items-center gap-2 rounded-full border px-3 text-sm font-medium transition-colors',
          on
            ? 'border-brand bg-brand-tint text-foreground'
            : 'border-border-input bg-surface text-muted-foreground hover:text-foreground',
        )}
      >
        {label}
        <span
          className={cn(
            'rounded-full px-1.5 text-xs tabular-nums',
            on ? 'bg-brand text-on-brand' : 'bg-surface-sunken',
          )}
        >
          {count.toLocaleString('en-US')}
        </span>
      </Link>
    </li>
  );
  return (
    <ul aria-label={t.report.checkFilter} className="flex flex-wrap gap-2 print:hidden">
      {chip('ALL', t.report.allChecks, total, base, active === null)}
      {counts.map(({ filter, count }) =>
        chip(
          filter,
          filter === 'ERROR' ? (
            <StatusBadge status="ERROR" size="sm" className="-mx-1.5 bg-transparent" />
          ) : (
            <TierBadge tier={filter} size="sm" className="-mx-1.5 bg-transparent" />
          ),
          count,
          `${base}?checks=${filter}`,
          active === filter,
        ),
      )}
    </ul>
  );
}
