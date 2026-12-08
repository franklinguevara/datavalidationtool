import { notFound, redirect } from 'next/navigation';
import { pageActor } from '@/lib/auth/page-guard';
import { canSee } from '@/lib/authz/can';
import { runScope } from '@/lib/repos/scope';

/** Phase 1 URL → the run report's BU URL, only if the actor can see it (P2 §8.1, §4 rule 3). */
export default async function LegacyRun({ params }: PageProps<'/projects/[id]/runs/[runId]'>) {
  const { id, runId } = await params;
  const { actor } = await pageActor();
  const scope = await runScope(runId);
  if (!scope || scope.deleted || scope.projectId !== id || !canSee(actor, scope)) notFound();
  redirect(`/bu/${scope.buSlug}/projects/${scope.projectId}/runs/${scope.runId}`);
}
