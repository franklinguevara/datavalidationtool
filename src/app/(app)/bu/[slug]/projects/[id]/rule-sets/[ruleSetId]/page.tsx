import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { RuleSetWorkbench } from '@/components/rules/RuleSetWorkbench';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { formatDateTime } from '@/lib/format';
import { listRuns, projectTimezone } from '@/lib/repos/projects';
import { getRuleSet, listRuleSetVersions } from '@/lib/repos/rule-sets';
import { authorize, ruleSetScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Rule set' };

/** Rule set editor (MR §12.2): `ruleSet:read` (never Readers); saving and the dry run need `ruleSet:update`. */
export default async function RuleSetPage({ params }: PageProps<'/bu/[slug]/projects/[id]/rule-sets/[ruleSetId]'>) {
  const { slug, id, ruleSetId } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'ruleSet:read', await ruleSetScope(ruleSetId)));
  if (scope.buSlug !== slug || scope.projectId !== id) notFound();
  const canEdit = can(actor, 'ruleSet:update', scope);
  const [ruleSet, versions, timezone, runs] = await Promise.all([
    getRuleSet(ruleSetId),
    listRuleSetVersions(ruleSetId),
    projectTimezone(id),
    canEdit ? listRuns(id, 1) : null,
  ]);
  const projectPath = `/bu/${slug}/projects/${id}`;
  const runChoices = (runs?.runs ?? [])
    .filter((r) => r.status !== 'RUNNING')
    .map((r) => ({ id: r.id, label: `${formatDateTime(new Date(r.startedAt), timezone)} · ${t.status[r.status as keyof typeof t.status]?.label ?? r.status}` }));
  return (
    <section className="space-y-6">
      <Breadcrumbs
        items={[
          { label: t.projects.title, href: `/bu/${slug}/projects` },
          { label: scope.projectName, href: projectPath },
          { label: t.workspace.tabs.ruleSets, href: `${projectPath}?tab=rule-sets` },
          { label: ruleSet.name },
        ]}
      />
      <header>
        <h1 className="text-2xl font-semibold">{ruleSet.name}</h1>
        {ruleSet.description ? <p className="text-sm text-muted-foreground">{ruleSet.description}</p> : null}
      </header>
      <RuleSetWorkbench ruleSet={ruleSet} versions={versions} runs={runChoices} timezone={timezone} canEdit={canEdit} projectPath={projectPath} />
    </section>
  );
}
