import Link from 'next/link';
import { redirect } from 'next/navigation';
import { BuSwitcher } from '@/components/BuSwitcher';
import { SideNav } from '@/components/SideNav';
import { UserMenu } from '@/components/UserMenu';
import { currentSignedIn } from '@/lib/auth/actor';
import { can } from '@/lib/authz/can';
import { listBusForActor } from '@/lib/repos/bus';

/** Signed-in application shell (P2 §8.1). Pages inside still check their own permissions. */
export default async function AppLayout({ children }: LayoutProps<'/'>) {
  const signedIn = await currentSignedIn();
  if (!signedIn) redirect('/login');
  if (signedIn.setupRequired) redirect('/login/admin');
  const { actor, user } = signedIn;
  if (!actor.isSystemAdmin && actor.memberships.size === 0) redirect('/no-access');
  const bus = await listBusForActor(actor);

  return (
    <>
      <header className="flex items-center justify-between gap-4 border-b bg-background px-6 py-3 print:hidden">
        <div className="flex items-center gap-6">
          <Link href="/" className="text-lg font-semibold">
            Data Validation Tool
          </Link>
          <BuSwitcher bus={bus.map((b) => ({ slug: b.slug, name: b.name, role: b.role, archived: b.archived }))} systemAdmin={actor.isSystemAdmin} />
        </div>
        <UserMenu name={user.name} email={user.email} breakGlass={user.authType === 'LOCAL'} />
      </header>
      <div className="flex flex-1">
        <SideNav memberBus={bus.filter((b) => can(actor, 'member:read', { buId: b.id, archived: b.archived })).map((b) => b.slug)} auditBus={bus.filter((b) => can(actor, 'audit:read', { buId: b.id, archived: b.archived })).map((b) => b.slug)} systemAdmin={actor.isSystemAdmin} />
        <main className="min-w-0 flex-1 p-6 print:p-0">{children}</main>
      </div>
    </>
  );
}
