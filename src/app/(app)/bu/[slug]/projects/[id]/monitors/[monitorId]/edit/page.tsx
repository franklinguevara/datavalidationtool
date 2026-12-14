import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { MonitorWizard } from '@/components/monitors/MonitorWizard';
import { monitorToInput } from '@/components/monitors/monitor-text';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { monitorProjectFacts, monitorView } from '@/lib/repos/monitors';
import { authorize, monitorScope } from '@/lib/repos/scope';
import { wizardData } from '../../wizard-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.monitors.editMonitor };

/** Edit monitor (SPEC_MONITORS_AND_RULES §12.3): `monitor:update`; the monitor must belong to the project in the URL. */
export default async function EditMonitorPage({ params }: PageProps<'/bu/[slug]/projects/[id]/monitors/[monitorId]/edit'>) {
  const { slug, id, monitorId } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'monitor:update', await monitorScope(monitorId)));
  if (scope.buSlug !== slug || scope.projectId !== id) notFound();
  const [m, project, data] = await Promise.all([monitorView(scope.monitorId), monitorProjectFacts(scope.projectId), wizardData(scope.projectId, scope.monitorId)]);
  if (!m) notFound();
  const projectPath = `/bu/${slug}/projects/${scope.projectId}`;
  return (
    <section className="mx-auto max-w-6xl space-y-6">
      <Breadcrumbs
        items={[
          { label: project.bu.name, href: `/bu/${slug}/projects` },
          { label: project.name, href: projectPath },
          { label: m.name, href: `${projectPath}/monitors/${m.id}` },
          { label: t.monitors.editMonitor },
        ]}
      />
      <h1 className="text-2xl font-semibold">{t.monitors.editMonitor}</h1>
      <MonitorWizard mode="edit" projectId={scope.projectId} projectPath={projectPath} monitorId={m.id} initial={monitorToInput(m)} syncFromProject={m.syncFromProject} {...data} />
    </section>
  );
}
