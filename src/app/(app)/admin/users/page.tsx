import type { Metadata } from 'next';
import { PageHeader } from '@/components/shell/PageHeader';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { requirePermission } from '@/lib/authz/errors';
import { listAllUsers } from '@/lib/repos/users';
import { UsersAdmin } from './UsersAdmin';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.admin.users };

/** Admin → Users (P2 §8.3, `user:manageGlobal`). */
export default async function AdminUsersPage() {
  const { actor } = await pageActor();
  await guard(() => requirePermission(actor, 'user:manageGlobal', {}));
  return (
    <section className="space-y-6">
      <PageHeader crumbs={[{ label: t.admin.title, href: '/admin' }, { label: t.admin.users }]} title={t.admin.users} subtitle={t.admin.subtitles.users} />
      <UsersAdmin users={await listAllUsers()} selfId={actor.user?.id ?? null} />
    </section>
  );
}
