'use client';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { t } from '@/i18n/en';
import { authClient } from '@/lib/auth/client';

/**
 * "Sign in with Microsoft" following Microsoft's identity branding rules: the four-square
 * Microsoft logo, 41 px high, Segoe UI-like 15 px semibold label, light/dark variants from tokens.
 */
export function MicrosoftSignInButton({ next }: { next: string }) {
  const [busy, setBusy] = useState(false);
  async function signIn() {
    setBusy(true);
    const r = await authClient.signIn.social({ provider: 'microsoft', callbackURL: next, errorCallbackURL: '/login' });
    if (r.error) setBusy(false);
  }
  return (
    <button
      type="button"
      onClick={signIn}
      disabled={busy}
      className="inline-flex h-[41px] w-full items-center justify-center gap-3 rounded-none border border-ms-button-border bg-ms-button px-3 text-[15px] font-semibold text-ms-button-text transition-opacity hover:opacity-90 disabled:opacity-70"
    >
      {busy ? (
        <Loader2 className="size-[21px] animate-spin" aria-hidden />
      ) : (
        <svg width="21" height="21" viewBox="0 0 21 21" aria-hidden focusable="false">
          <rect x="1" y="1" width="9" height="9" className="fill-ms-red" />
          <rect x="11" y="1" width="9" height="9" className="fill-ms-green" />
          <rect x="1" y="11" width="9" height="9" className="fill-ms-blue" />
          <rect x="11" y="11" width="9" height="9" className="fill-ms-yellow" />
        </svg>
      )}
      {busy ? t.auth.redirecting : t.auth.microsoft}
    </button>
  );
}
