import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { currentSignedIn } from '@/lib/auth/actor';
import { safeNextPath } from '@/lib/auth/next-path';
import { env } from '@/lib/env';
import { MicrosoftSignInButton } from './MicrosoftSignInButton';

export const dynamic = 'force-dynamic';

const ERRORS: Record<string, string> = {
  unable_to_create_user: 'Your Microsoft account cannot sign in to DVT. Ask your administrator to check your access.',
  signup_disabled: 'Your Microsoft account cannot sign in to DVT. Ask your administrator to check your access.',
  account_not_linked: 'This Microsoft account does not match the DVT user with this email. Ask your administrator.',
  access_denied: 'Sign-in was cancelled.',
};

/** P2 §8.1 /login: product name, "Sign in with Microsoft", small emergency admin link. */
export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const sp = await searchParams;
  const next = safeNextPath(sp.next);
  const signedIn = await currentSignedIn();
  if (signedIn && !signedIn.setupRequired) redirect(next);

  const e = env();
  const entra = Boolean(e.ENTRA_TENANT_ID && e.ENTRA_CLIENT_ID && e.ENTRA_CLIENT_SECRET);
  const error = typeof sp.error === 'string' ? (ERRORS[sp.error] ?? 'Sign-in failed. Try again, or ask your administrator.') : null;

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle className="text-xl">Data Validation Tool</CardTitle>
        <CardDescription>Sign in with your work account.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error ? (
          <p role="alert" className="rounded border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {entra ? (
          <MicrosoftSignInButton next={next} />
        ) : (
          <p className="text-sm text-muted-foreground">Microsoft sign-in is not configured on this server (ENTRA_* settings).</p>
        )}
        {e.DVT_BREAKGLASS_ENABLED ? (
          <Link href="/login/admin" className="self-center text-xs text-muted-foreground underline-offset-4 hover:underline">
            Emergency admin sign-in
          </Link>
        ) : null}
      </CardContent>
    </Card>
  );
}
