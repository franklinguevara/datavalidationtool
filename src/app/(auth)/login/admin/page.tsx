import { notFound, redirect } from 'next/navigation';
import { currentSignedIn } from '@/lib/auth/actor';
import { env } from '@/lib/env';
import { BreakGlassForm } from './BreakGlassForm';

export const dynamic = 'force-dynamic';

/** P2 §3.2 /login/admin: username + password + TOTP; forced password change and TOTP enrollment on first use. */
export default async function BreakGlassPage() {
  if (!env().DVT_BREAKGLASS_ENABLED) notFound();
  const signedIn = await currentSignedIn();
  if (signedIn && !signedIn.setupRequired) redirect('/');
  const setup = signedIn?.setupRequired
    ? { mustChangePassword: signedIn.user.mustChangePassword, needsTotp: !signedIn.user.twoFactorEnabled }
    : null;
  return <BreakGlassForm setup={setup} />;
}
