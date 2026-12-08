import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { grantableRoles } from '@/lib/authz/member-rules';
import { listMembers } from '@/lib/repos/members';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';
import { MembersManager } from './MembersManager';

export const dynamic = 'force-dynamic';

/** BU members (P2 §8.2, `member:read`). Every change is checked again on the server (P2 §1.4). */
export default async function MembersPage({ params }: PageProps<'/bu/[slug]/members'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'member:read', await buScopeBySlug(slug)));
  const { members, projects } = await listMembers(scope.buId);
  const canManage = can(actor, 'member:add', scope);
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold">Members</h1>
      <MembersManager
        buId={scope.buId}
        members={members}
        projects={projects}
        canManage={canManage}
        grantable={canManage ? grantableRoles(actor, scope.buId).filter((r) => r !== 'OWNER') as ('ADMIN' | 'MAINTAINER' | 'READER')[] : []}
        selfId={actor.user?.id ?? null}
        systemAdmin={actor.isSystemAdmin}
      />
    </section>
  );
}
