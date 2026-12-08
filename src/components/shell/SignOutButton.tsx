'use client';

import { LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n/en';
import { authClient } from '@/lib/auth/client';

/** Plain sign-out button for pages without the app shell (no-access). */
export function SignOutButton() {
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <Button
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await authClient.signOut().catch(() => undefined);
        router.replace('/login');
        router.refresh();
      }}
    >
      <LogOut aria-hidden />
      {t.shell.signOut}
    </Button>
  );
}
