import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { t } from '@/i18n/en';

export interface Crumb {
  label: string;
  href?: string;
}

/** §6.9 breadcrumbs below the header: BU › Project › Run. The last crumb is the current page. */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label={t.shell.breadcrumb} className="mb-4 print:hidden">
      <ol className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${c.label}-${i}`} className="flex min-w-0 items-center gap-1">
              {c.href && !last ? (
                <Link href={c.href} className="truncate rounded-sm hover:text-foreground hover:underline">
                  {c.label}
                </Link>
              ) : (
                <span aria-current={last ? 'page' : undefined} className={last ? 'truncate font-medium text-foreground' : 'truncate'}>
                  {c.label}
                </span>
              )}
              {last ? null : <ChevronRight className="size-4 shrink-0 text-subtle-foreground" aria-hidden />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
