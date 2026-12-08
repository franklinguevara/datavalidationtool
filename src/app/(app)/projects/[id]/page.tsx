import { notFound, redirect } from 'next/navigation';
import { pageActor } from '@/lib/auth/page-guard';
import { canSee } from '@/lib/authz/can';
import { projectScope } from '@/lib/repos/scope';

/** Phase 1 URL → the project's BU URL, only if the actor can see it (P2 §8.1, §4 rule 3). */
export default async function LegacyProject({ params, searchParams }: PageProps<'/projects/[id]'>) {
  const { id } = await params;
  const { actor } = await pageActor();
  const scope = await projectScope(id);
  if (!scope || !canSee(actor, scope)) notFound();
  const page = (await searchParams).page;
  redirect(`/bu/${scope.buSlug}/projects/${scope.projectId}${typeof page === 'string' ? `?page=${encodeURIComponent(page)}` : ''}`);
}
