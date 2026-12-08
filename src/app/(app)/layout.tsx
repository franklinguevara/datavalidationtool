import { redirect } from 'next/navigation';
import { AppHeader } from '@/components/shell/AppHeader';
import { Footer } from '@/components/shell/Footer';
import type { NavAccess } from '@/components/shell/nav';
import { Sidebar } from '@/components/shell/Sidebar';
import { currentSignedIn } from '@/lib/auth/actor';
import { can } from '@/lib/authz/can';
import { listBusForActor } from '@/lib/repos/bus';

/** Any project in a BU: "Run now" needs project scope, and every non-Reader role may run every project of its BU. */
const ANY_PROJECT = '*';

/** Signed-in application shell (DESIGN_SPEC §4.1, P2 §8.1). Pages inside still check their own permissions. */
export default async function AppLayout({ children }: LayoutProps<'/'>) {
  const signedIn = await currentSignedIn();
  if (!signedIn) redirect('/login');
  if (signedIn.setupRequired) redirect('/login/admin');
  const { actor, user } = signedIn;
  if (!actor.isSystemAdmin && actor.memberships.size === 0) redirect('/no-access');
  const bus = await listBusForActor(actor);
  const scope = (b: (typeof bus)[number]) => ({ buId: b.id, archived: b.archived });
  const access: NavAccess = {
    memberBus: bus.filter((b) => can(actor, 'member:read', scope(b))).map((b) => b.slug),
    auditBus: bus.filter((b) => can(actor, 'audit:read', scope(b))).map((b) => b.slug),
    systemAdmin: actor.isSystemAdmin,
  };
  const runnableBus = bus.filter((b) => can(actor, 'report:run', { ...scope(b), projectId: ANY_PROJECT })).map((b) => b.slug);

  return (
    <>
      <AppHeader
        bus={bus.map((b) => ({ slug: b.slug, name: b.name, role: b.role, archived: b.archived }))}
        access={access}
        runnableBus={runnableBus}
        user={{ name: user.name, email: user.email, breakGlass: user.authType === 'LOCAL' }}
      />
      <div className="flex flex-1 bg-page">
        <Sidebar access={access} />
        <div className="flex min-w-0 flex-1 flex-col">
          <main id="main" tabIndex={-1} className="mx-auto w-full max-w-(--content-max) flex-1 px-4 py-6 md:px-6 print:p-0">
            {children}
          </main>
          <Footer />
        </div>
      </div>
    </>
  );
}
