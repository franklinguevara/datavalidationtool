import type { ReactNode } from 'react';
import { Breadcrumbs } from './Breadcrumbs';

/** Page title block (DESIGN_SPEC §6.9): breadcrumbs, h1, one-line subtitle, actions on the right. */
export function PageHeader({ crumbs, title, subtitle, actions }: { crumbs: { label: string; href?: string }[]; title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="space-y-4">
      <Breadcrumbs items={crumbs} />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{title}</h1>
          {subtitle ? <p className="max-w-prose text-sm text-muted-foreground">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}
