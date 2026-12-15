import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { MonitorWizard } from '@/components/monitors/MonitorWizard';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { monitorProjectFacts } from '@/lib/repos/monitors';
import { authorize, projectScope } from '@/lib/repos/scope';
import { wizardData } from '../wizard-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.monitors.newMonitor };

/** New monitor (SPEC_MONITORS_AND_RULES §12.3): `monitor:create` on the project. */
export default async function NewMonitorPage({ params }: PageProps<'/bu/[slug]/projects/[id]/monitors/new'>) {
  const { slug, id } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'monitor:create', await projectScope(id)));
  if (scope.buSlug !== slug) notFound();
  const [project, data] = await Promise.all([monitorProjectFacts(scope.projectId), wizardData(scope.projectId, null)]);
  const projectPath = `/bu/${slug}/projects/${scope.projectId}`;
  return (
    <section className="mx-auto max-w-6xl space-y-6">
      <Breadcrumbs
        items={[
          { label: project.bu.name, href: `/bu/${slug}/projects` },
          { label: project.name, href: projectPath },
          { label: t.monitors.newMonitor },
        ]}
      />
      <h1 className="text-2xl font-semibold">{t.monitors.newMonitor}</h1>
      <MonitorWizard
        mode="create"
        projectId={scope.projectId}
        projectPath={projectPath}
        initial={{
          name: '',
          description: null,
          sourceConnectionId: '',
          targetConnectionId: '',
          querySetId: '',
          checkSelection: 'ALL',
          ruleSetId: null,
          enabled: true,
          schedule: { type: 'MANUAL' },
          timezone: project.timezone,
          window: { mode: 'NONE' },
          freshness: null,
          keepMatchedKeys: false,
          upstream: [],
        }}
        {...data}
      />
    </section>
  );
}
