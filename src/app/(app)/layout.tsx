import Link from 'next/link';
import { redirect } from 'next/navigation';
import { UserMenu } from '@/components/UserMenu';
import { currentSignedIn } from '@/lib/auth/actor';

/** Signed-in application shell (P2 §8.1). Pages inside still check their own permissions. */
export default async function AppLayout({ children }: LayoutProps<'/'>) {
  const signedIn = await currentSignedIn();
  if (!signedIn) redirect('/login');
  if (signedIn.setupRequired) redirect('/login/admin');
  const { actor, user } = signedIn;
  if (!actor.isSystemAdmin && actor.memberships.size === 0) redirect('/no-access');

  return (
    <>
      <header className="flex items-center justify-between gap-4 border-b bg-background px-6 py-3 print:hidden">
        <Link href="/" className="text-lg font-semibold">
          Data Validation Tool
        </Link>
        <UserMenu name={user.name} email={user.email} breakGlass={user.authType === 'LOCAL'} />
      </header>
      <div className="flex flex-1">
        <nav aria-label="Main" className="w-48 shrink-0 border-r px-4 py-6 print:hidden">
          <Link href="/" className="block rounded px-2 py-1 text-sm font-medium hover:bg-muted">
            Projects
          </Link>
        </nav>
        <main className="min-w-0 flex-1 p-6 print:p-0">{children}</main>
      </div>
    </>
  );
}
