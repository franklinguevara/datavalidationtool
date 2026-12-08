'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from 'cn';

/** Left navigation: links for the current BU (from the URL) and the admin area. Visibility only; pages check again. */
export function SideNav({ auditBus, systemAdmin }: { auditBus: string[]; systemAdmin: boolean }) {
  const pathname = usePathname();
  const slug = /^\/bu\/([^/]+)/.exec(pathname)?.[1];
  const item = (href: string, label: string) => (
    <Link
      key={href}
      href={href}
      aria-current={pathname.startsWith(href) ? 'page' : undefined}
      className={cn('block rounded px-2 py-1 text-sm font-medium hover:bg-muted', pathname.startsWith(href) && 'bg-muted')}
    >
      {label}
    </Link>
  );
  return (
    <nav aria-label="Main" className="w-48 shrink-0 space-y-4 border-r px-4 py-6 print:hidden">
      <div className="space-y-1">
        {slug ? item(`/bu/${slug}/projects`, 'Projects') : item('/', 'Projects')}
        {slug && auditBus.includes(slug) ? item(`/bu/${slug}/audit`, 'Audit log') : null}
      </div>
      {systemAdmin ? (
        <div className="space-y-1">
          <p className="px-2 text-xs font-medium uppercase text-muted-foreground">Administration</p>
          {item('/admin/audit', 'Audit log (all)')}
        </div>
      ) : null}
    </nav>
  );
}
