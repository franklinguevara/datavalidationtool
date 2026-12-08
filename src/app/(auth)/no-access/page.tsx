import { redirect } from 'next/navigation';
import { SignOutButton } from '@/components/shell/SignOutButton';
import { currentSignedIn } from '@/lib/auth/actor';

export const dynamic = 'force-dynamic';

/** P2 §3.1: signed in, but no business unit yet. */
export default async function NoAccessPage() {
  const signedIn = await currentSignedIn();
  if (!signedIn) redirect('/login');
  if (signedIn.setupRequired) redirect('/login/admin');
  if (signedIn.actor.isSystemAdmin || signedIn.actor.memberships.size > 0) redirect('/');
  const { user } = signedIn;
  return (
    <div className="w-full max-w-md space-y-6 text-sm">
      <h1 className="text-2xl font-semibold">No access yet</h1>
      <div className="flex flex-col gap-4">
        <p>
          You&apos;re signed in, but you don&apos;t have access to any business unit yet. Ask your BU Owner or Admin to add you.
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border bg-surface p-3">
          <dt className="text-muted-foreground">Name</dt>
          <dd>{user.name}</dd>
          <dt className="text-muted-foreground">Email</dt>
          <dd>{user.email}</dd>
        </dl>
        <div>
          <SignOutButton />
        </div>
      </div>
    </div>
  );
}
