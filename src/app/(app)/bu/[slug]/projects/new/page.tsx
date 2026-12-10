import type { Metadata } from 'next';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { t } from '@/i18n/en';
import { oracleEnabled } from '@/lib/connectors/oracle-flag';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { env } from '@/lib/env';
import { buDisplayName } from '@/lib/repos/bus';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';
import { NewProjectForm } from './NewProjectForm';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.wizard.title };

export default async function NewProjectPage({ params }: PageProps<'/bu/[slug]/projects/new'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'project:create', await buScopeBySlug(slug)));
  const buName = (await buDisplayName(scope.buId)) || slug;
  return (
    <section className="mx-auto max-w-6xl space-y-6">
      <Breadcrumbs items={[{ label: buName, href: `/bu/${slug}/projects` }, { label: t.projects.title, href: `/bu/${slug}/projects` }, { label: t.wizard.title }]} />
      <div>
        <h1 className="text-2xl font-semibold">{t.wizard.title}</h1>
        <p className="text-sm text-muted-foreground">{t.wizard.subtitle(buName)}</p>
      </div>
      <NewProjectForm buId={scope.buId} buSlug={slug} defaultTimezone={env().DVT_DEFAULT_TIMEZONE} oracleEnabled={oracleEnabled()} />
    </section>
  );
}
