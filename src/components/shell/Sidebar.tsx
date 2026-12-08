'use client';

import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { cn } from 'cn';
import { t } from '@/i18n/en';
import { buSlugFrom, isActive, navSections, type NavAccess } from './nav';

const KEY = 'dvt.sidebar.collapsed';
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const readCollapsed = () => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};
function setCollapsed(v: boolean) {
  try {
    localStorage.setItem(KEY, v ? '1' : '0');
  } catch {
    /* private mode: keep in memory only */
  }
  listeners.forEach((l) => l());
}

/** The nav links, shared by the desktop sidebar and the mobile sheet. */
export function NavLinks({
  access,
  collapsed = false,
  onNavigate,
}: {
  access: NavAccess;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const sections = navSections(buSlugFrom(pathname), access);
  return (
    <div className="space-y-6">
      {sections.map((section, i) => (
        <div key={i} className="space-y-1">
          {section.label ? (
            collapsed ? (
              <div className="mx-3 border-t" aria-hidden />
            ) : (
              <p className="px-3 pb-1 text-xs font-semibold tracking-wide text-subtle-foreground uppercase">
                {section.label}
              </p>
            )
          ) : null}
          {section.items.map((item) => {
            const active = isActive(pathname, item);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                title={collapsed ? item.label : undefined}
                className={cn(
                  'relative flex h-10 items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-sunken hover:text-foreground',
                  active && 'bg-brand-tint text-foreground hover:bg-brand-tint',
                  collapsed && 'justify-center px-0',
                )}
              >
                {active ? (
                  <span aria-hidden className="absolute inset-y-1.5 left-0 w-1 rounded-r-sm bg-brand" />
                ) : null}
                <item.Icon
                  className={cn('size-5 shrink-0', active && 'text-brand')}
                  strokeWidth={1.75}
                  aria-hidden
                />
                <span className={cn(collapsed && 'sr-only')}>{item.label}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** §4.1 left sidebar: 240 px, collapsible to 64 px icons-only (remembered in this browser). Hidden below md. */
export function Sidebar({ access }: { access: NavAccess }) {
  const collapsed = useSyncExternalStore(subscribe, readCollapsed, () => false);
  return (
    <div
      className={cn(
        'hidden shrink-0 border-r bg-surface transition-[width] duration-200 md:block print:hidden',
        collapsed ? 'w-16' : 'w-60',
      )}
    >
      <nav
        aria-label={t.shell.mainNav}
        className={cn(
          'sticky top-16 flex h-[calc(100dvh-4rem)] flex-col justify-between py-4',
          collapsed ? 'px-2' : 'px-3',
        )}
      >
        <NavLinks access={access} collapsed={collapsed} />
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          aria-label={collapsed ? t.shell.expandNav : t.shell.collapseNav}
          title={collapsed ? t.shell.expandNav : t.shell.collapseNav}
          className={cn(
            'flex h-9 items-center gap-3 rounded-md px-3 text-sm text-muted-foreground hover:bg-surface-sunken hover:text-foreground',
            collapsed && 'justify-center px-0',
          )}
        >
          {collapsed ? (
            <PanelLeftOpen className="size-5" strokeWidth={1.75} aria-hidden />
          ) : (
            <PanelLeftClose className="size-5" strokeWidth={1.75} aria-hidden />
          )}
          <span className={cn(collapsed && 'sr-only')}>{t.shell.collapseNav}</span>
        </button>
      </nav>
    </div>
  );
}
