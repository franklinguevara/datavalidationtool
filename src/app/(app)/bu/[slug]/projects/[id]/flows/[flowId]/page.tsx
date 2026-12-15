import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { FlowWorkbench } from '@/components/flows/FlowWorkbench';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { parseFlow } from '@/lib/flows/parse';
import { getFlowDefinition, listFlowVersions } from '@/lib/repos/flows';
import { projectTimezone } from '@/lib/repos/projects';
import { authorize, flowScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Flow' };

/** Flow editor (FH §7): `flow:read` sees the YAML, preview and history; saving and deleting need `flow:edit`. */
export default async function FlowPage({ params }: PageProps<'/bu/[slug]/projects/[id]/flows/[flowId]'>) {
  const { slug, id, flowId } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'flow:read', await flowScope(flowId)));
  if (scope.buSlug !== slug || scope.projectId !== id) notFound();
  const [flow, versions, timezone] = await Promise.all([getFlowDefinition(flowId), listFlowVersions(flowId), projectTimezone(id)]);
  const projectPath = `/bu/${slug}/projects/${id}`;
  const parsed = parseFlow(flow.yaml);
  const label = parsed.ok ? parsed.flow.label : flow.name;
  return (
    <section className="space-y-6">
      <Breadcrumbs
        items={[
          { label: t.projects.title, href: `/bu/${slug}/projects` },
          { label: scope.projectName, href: projectPath },
          { label: t.workspace.tabs.flows, href: `${projectPath}?tab=flows` },
          { label },
        ]}
      />
      <header>
        <h1 className="text-2xl font-semibold">{label}</h1>
        <p className="font-mono text-sm text-muted-foreground">{flow.name}</p>
      </header>
      <FlowWorkbench flow={flow} versions={versions} timezone={timezone} canEdit={can(actor, 'flow:edit', scope)} projectPath={projectPath} />
    </section>
  );
}
