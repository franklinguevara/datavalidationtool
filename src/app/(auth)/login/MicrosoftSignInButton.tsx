'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth/client';

export function MicrosoftSignInButton({ next }: { next: string }) {
  const [busy, setBusy] = useState(false);
  async function signIn() {
    setBusy(true);
    const r = await authClient.signIn.social({ provider: 'microsoft', callbackURL: next, errorCallbackURL: '/login' });
    if (r.error) setBusy(false);
  }
  return (
    <Button onClick={signIn} disabled={busy} className="w-full">
      {busy ? 'Redirecting to Microsoft…' : 'Sign in with Microsoft'}
    </Button>
  );
}
