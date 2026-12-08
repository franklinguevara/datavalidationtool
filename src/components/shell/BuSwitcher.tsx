'use client';

import { Check, ChevronsUpDown } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { cn } from 'cn';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n/en';
import { ROLE_LABELS } from '@/lib/format';
import { buSlugFrom } from './nav';

export interface BuOption {
  slug: string;
  name: string;
  role: keyof typeof ROLE_LABELS | null;
  archived: boolean;
}

/** Header BU switcher (§4.1, P2 §8.1): the user's BUs with their role; System Admins see every BU. */
export function BuSwitcher({ bus, systemAdmin }: { bus: BuOption[]; systemAdmin: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const current = bus.find((b) => b.slug === buSlugFrom(pathname));
  if (bus.length === 0) return null;
  const roleOf = (b: BuOption) => (b.role ? ROLE_LABELS[b.role] : systemAdmin ? t.shell.systemAdmin : '');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${t.shell.businessUnit}: ${current?.name ?? t.shell.chooseBu}`}
        className="inline-flex h-9 max-w-36 min-w-0 items-center gap-2 rounded-md border sm:max-w-56 border-on-navy/25 px-3 text-sm font-medium text-on-navy hover:bg-on-navy/10 focus-visible:outline-on-navy"
      >
        <span className="truncate">{current?.name ?? t.shell.chooseBu}</span>
        <ChevronsUpDown className="size-4 shrink-0 text-on-navy-muted" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t.shell.businessUnit}</DropdownMenuLabel>
          {bus.map((b) => (
            <DropdownMenuItem key={b.slug} onClick={() => router.push(`/bu/${b.slug}/projects`)} className="items-start py-2">
              <Check className={cn('mt-0.5 size-4', b.slug === current?.slug ? 'text-brand' : 'invisible')} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {b.name}
                  {b.archived ? <span className="font-normal text-muted-foreground"> ({t.shell.archived})</span> : null}
                </span>
                <span className="block text-xs text-muted-foreground">{roleOf(b)}</span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
