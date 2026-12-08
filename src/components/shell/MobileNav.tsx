'use client';

import { Menu } from 'lucide-react';
import { useState } from 'react';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { t } from '@/i18n/en';
import type { NavAccess } from './nav';
import { NavLinks } from './Sidebar';

/** Below 768 px the sidebar becomes a sheet opened from the header (§6.8). */
export function MobileNav({ access }: { access: NavAccess }) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        aria-label={t.shell.expandNav}
        className="inline-flex size-9 items-center justify-center rounded-md text-on-navy hover:bg-on-navy/10 focus-visible:outline-on-navy md:hidden"
      >
        <Menu className="size-5" strokeWidth={1.75} aria-hidden />
      </SheetTrigger>
      <SheetContent side="left" className="w-72 p-4">
        <SheetTitle className="sr-only">{t.shell.mainNav}</SheetTitle>
        <nav aria-label={t.shell.mainNav} className="pt-8">
          <NavLinks access={access} onNavigate={() => setOpen(false)} />
        </nav>
      </SheetContent>
    </Sheet>
  );
}
