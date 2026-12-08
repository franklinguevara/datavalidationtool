import { oracleEnabled } from '@/lib/connectors/oracle';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { env } from '@/lib/env';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';
import { NewProjectForm } from './NewProjectForm';

export const dynamic = 'force-dynamic';

export default async function NewProjectPage({ params }: PageProps<'/bu/[slug]/projects/new'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'project:create', await buScopeBySlug(slug)));
  return (
    <section className="mx-auto max-w-6xl space-y-6">
      <h1 className="text-2xl font-semibold">New project</h1>
      <NewProjectForm buId={scope.buId} buSlug={slug} defaultTimezone={env().DVT_DEFAULT_TIMEZONE} oracleEnabled={oracleEnabled()} />
    </section>
  );
}
