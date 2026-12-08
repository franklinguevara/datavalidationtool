import Link from 'next/link';
import { DvtLogo } from '@/components/brand/DvtLogo';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import { t } from '@/i18n/en';
import { BuSwitcher, type BuOption } from './BuSwitcher';
import { CommandMenu } from './CommandMenu';
import { MobileNav } from './MobileNav';
import type { NavAccess } from './nav';
import { UserMenu } from './UserMenu';

/**
 * §4.1 header: 64 px navy bar with the white DVT wordmark (links to projects home), descriptor
 * (≥ 1280 px), BU switcher, command menu, theme toggle and user menu.
 */
export function AppHeader({
  bus,
  access,
  runnableBus,
  user,
}: {
  bus: BuOption[];
  access: NavAccess;
  runnableBus: string[];
  user: { name: string; email: string; breakGlass: boolean };
}) {
  return (
    <header className="sticky top-0 z-40 flex h-16 items-center gap-2 bg-navy px-3 text-on-navy md:gap-4 md:px-6 print:hidden">
      <a href="#main" className="sr-only rounded-sm bg-surface px-3 py-2 text-foreground focus:not-sr-only focus:absolute focus:top-3 focus:left-3">
        {t.app.skipToContent}
      </a>
      <MobileNav access={access} />
      <Link href="/" className="rounded-sm px-1 focus-visible:outline-on-navy md:px-2">
        <DvtLogo size={30} tone="onDark" withDescriptor />
      </Link>
      <div className="ml-1 md:ml-4">
        <BuSwitcher bus={bus} systemAdmin={access.systemAdmin} />
      </div>
      <div className="ml-auto flex items-center gap-1 md:gap-2">
        <CommandMenu access={access} runnableBus={runnableBus} />
        <ThemeToggle />
        <UserMenu {...user} />
      </div>
    </header>
  );
}
