'use client';

import { LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n/en';
import { authClient } from '@/lib/auth/client';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('') || '?';

/** Header user menu (§4.1, P2 §8.1): who you are, and sign out. */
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
    <DropdownMenu>
      <DropdownMenuTrigger
        className="inline-flex h-9 items-center gap-2 rounded-md pr-1 pl-1 text-sm text-on-navy hover:bg-on-navy/10 focus-visible:outline-on-navy sm:pr-3"
      >
        <span aria-hidden className="flex size-7 items-center justify-center rounded-full bg-on-navy text-xs font-semibold text-navy">
          {initials(name)}
        </span>
        <span className="sr-only font-medium lg:not-sr-only lg:max-w-40 lg:truncate">{name}</span>
        <span className="sr-only">{` (${t.shell.account})`}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="space-y-0.5 py-2">
            <span className="block font-medium text-foreground">{name}</span>
            {breakGlass ? (
              <span className="inline-block rounded-sm bg-status-fail-bg px-1.5 py-0.5 text-xs font-medium text-status-fail">{t.shell.emergencyAdmin}</span>
            ) : (
              <span className="block truncate text-xs font-normal text-muted-foreground">{email}</span>
            )}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={signOut} disabled={busy}>
          <LogOut aria-hidden />
          {t.shell.signOut}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
