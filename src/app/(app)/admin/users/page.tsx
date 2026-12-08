import { guard, pageActor } from '@/lib/auth/page-guard';
import { requirePermission } from '@/lib/authz/errors';
import { listAllUsers } from '@/lib/repos/users';
import { UsersAdmin } from './UsersAdmin';

export const dynamic = 'force-dynamic';

/** Admin → Users (P2 §8.3, `user:manageGlobal`). */
export default async function AdminUsersPage() {
  const { actor } = await pageActor();
  await guard(() => requirePermission(actor, 'user:manageGlobal', {}));
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold">Users</h1>
      <UsersAdmin users={await listAllUsers()} selfId={actor.user?.id ?? null} />
    </section>
  );
}
