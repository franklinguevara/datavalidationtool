import { AlertCircle, ShieldAlert } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { t } from '@/i18n/en';
import { currentSignedIn } from '@/lib/auth/actor';
import { safeNextPath } from '@/lib/auth/next-path';
import { env } from '@/lib/env';
import { MicrosoftSignInButton } from './MicrosoftSignInButton';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sign in' };

/** P2 §8.1 / DESIGN_SPEC §4.2 /login: "Sign in with Microsoft", small emergency admin link. */
export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const sp = await searchParams;
  const next = safeNextPath(sp.next);
  const signedIn = await currentSignedIn();
  if (signedIn && !signedIn.setupRequired) redirect(next);

  const e = env();
  const entra = Boolean(e.ENTRA_TENANT_ID && e.ENTRA_CLIENT_ID && e.ENTRA_CLIENT_SECRET);
  const error = typeof sp.error === 'string' ? (t.auth.errors[sp.error] ?? t.auth.genericError) : null;

  return (
    <div className="w-full max-w-sm space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">{t.auth.signInTitle}</h1>
        <p className="text-sm text-muted-foreground">{t.auth.signInIntro}</p>
      </div>
      {error ? (
        <p role="alert" className="flex items-start gap-2 rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg p-3 text-sm">
          <AlertCircle className="mt-px size-4 shrink-0 text-status-fail" aria-hidden />
          {error}
        </p>
      ) : null}
      {entra ? (
        <MicrosoftSignInButton next={next} />
      ) : (
        <p className="rounded-md border bg-surface p-3 text-sm text-muted-foreground">{t.auth.notConfigured}</p>
      )}
      {e.DVT_BREAKGLASS_ENABLED ? (
        <p className="border-t pt-6 text-center">
          <Link href="/login/admin" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground hover:underline">
            <ShieldAlert className="size-3.5" aria-hidden />
            {t.auth.emergency}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
