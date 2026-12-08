import { redirect } from 'next/navigation';
import { UserMenu } from '@/components/UserMenu';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle className="text-xl">No access yet</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <p>
          You&apos;re signed in, but you don&apos;t have access to any business unit yet. Ask your BU Owner or Admin to add you.
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded border bg-muted/40 p-3">
          <dt className="text-muted-foreground">Name</dt>
          <dd>{user.name}</dd>
          <dt className="text-muted-foreground">Email</dt>
          <dd>{user.email}</dd>
        </dl>
        <UserMenu name={user.name} email={user.email} breakGlass={false} />
      </CardContent>
    </Card>
  );
}
