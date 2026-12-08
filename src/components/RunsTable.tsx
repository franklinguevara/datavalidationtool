import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { RunsHistory } from '@/components/RunsHistory';
import { t } from '@/i18n/en';
import type { RunListItem } from '@/lib/repos/projects';

/** Read-only runs list (Report Readers): the runs history without selection or delete. */
export function RunsTable({ basePath, runs, timezone }: { basePath: string; runs: RunListItem[]; timezone: string }) {
  return <RunsHistory basePath={basePath} runs={runs} timezone={timezone} canDelete={false} />;
}

const linkCls = 'inline-flex h-8 items-center gap-1 rounded-sm border border-border-strong bg-surface px-3 font-medium hover:bg-surface-sunken';
const offCls = 'inline-flex h-8 items-center gap-1 rounded-sm border px-3 text-muted-foreground';

/** Previous/next links that keep the other query params. */
export function Pager({ page, pageSize, total, href }: { page: number; pageSize: number; total: number; href: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const P = t.pager;
  return (
    <nav aria-label={P.label} className="flex items-center gap-3 text-sm">
      {page > 1 ? (
        <Link href={href(page - 1)} className={linkCls}>
          <ChevronLeft className="size-4" aria-hidden />
          {P.previous}
        </Link>
      ) : (
        <span className={offCls} aria-disabled="true">
          <ChevronLeft className="size-4" aria-hidden />
          {P.previous}
        </span>
      )}
      <span className="tabular-nums">{P.page(page, pages)}</span>
      {page < pages ? (
        <Link href={href(page + 1)} className={linkCls}>
          {P.next}
          <ChevronRight className="size-4" aria-hidden />
        </Link>
      ) : (
        <span className={offCls} aria-disabled="true">
          {P.next}
          <ChevronRight className="size-4" aria-hidden />
        </span>
      )}
    </nav>
  );
}
