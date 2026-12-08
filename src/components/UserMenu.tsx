'use client';
import { LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth/client';

/** Top-bar user menu (P2 §8.1): name, email, sign out. */
export function UserMenu({ name, email, breakGlass }: { name: string; email: string; breakGlass: boolean }) {
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  async function signOut() {
    setBusy(true);
    await authClient.signOut().catch(() => undefined);
    router.replace('/login');
    router.refresh();
  }
  return (
    <div className="flex items-center gap-3 text-sm">
      <div className="text-right leading-tight">
        <div className="font-medium">
          {name}
          {breakGlass ? <span className="ml-2 rounded bg-destructive/10 px-1.5 py-0.5 text-xs text-destructive">Emergency admin</span> : null}
        </div>
        {breakGlass ? null : <div className="text-muted-foreground">{email}</div>}
      </div>
      <Button variant="outline" size="sm" onClick={signOut} disabled={busy}>
        <LogOut aria-hidden className="size-4" />
        Sign out
      </Button>
    </div>
  );
}
