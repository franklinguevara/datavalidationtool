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
  // Keyed on the setup state: after the credentials step signs in, router.refresh() brings a new
  // `setup` and the form must start again at the step the server asks for (forced change, TOTP).
  const key = setup ? `setup-${setup.mustChangePassword}-${setup.needsTotp}` : 'credentials';
  return <BreakGlassForm key={key} setup={setup} />;
}
