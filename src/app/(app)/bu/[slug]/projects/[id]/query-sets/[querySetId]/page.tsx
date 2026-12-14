import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { QuerySetDetail } from '@/components/workspace/QuerySetDetail';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { projectTimezone } from '@/lib/repos/projects';
import { getQuerySet, listQuerySetVersions } from '@/lib/repos/query-sets';
import { authorize, querySetScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Query set' };

/** Query set detail (MR §12.2): `querySet:read` (no Readers: it shows SQL); edits need `querySet:update`. */
export default async function QuerySetPage({ params }: PageProps<'/bu/[slug]/projects/[id]/query-sets/[querySetId]'>) {
  const { slug, id, querySetId } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'querySet:read', await querySetScope(querySetId)));
  if (scope.buSlug !== slug || scope.projectId !== id) notFound();
  const [querySet, versions] = await Promise.all([getQuerySet(querySetId), listQuerySetVersions(querySetId, true)]);
  if (!querySet) notFound();
  const projectPath = `/bu/${slug}/projects/${id}`;
  const timezone = await projectTimezone(id);
  return (
    <section className="space-y-6">
      <Breadcrumbs
        items={[
          { label: t.projects.title, href: `/bu/${slug}/projects` },
          { label: scope.projectName, href: projectPath },
          { label: t.workspace.tabs.querySets, href: `${projectPath}?tab=query-sets` },
          { label: querySet.name },
        ]}
      />
      <header>
        <h1 className="text-2xl font-semibold">{querySet.name}</h1>
        {querySet.description ? <p className="text-sm text-muted-foreground">{querySet.description}</p> : null}
      </header>
      <QuerySetDetail
        querySet={querySet}
        versions={versions}
        timezone={timezone}
        canManage={can(actor, 'querySet:update', scope)}
        projectPath={projectPath}
        monitorsPath={`${projectPath}/monitors`}
      />
    </section>
  );
}
