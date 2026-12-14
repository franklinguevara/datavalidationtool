'use client';

import { MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/status';
import { Button, buttonVariants } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n/en';
import { DeleteDialog } from './ProjectHeader';

/**
 * Project workspace header (MR §12.2): name, description, the latest run's status, "New monitor" as the
 * primary action. Schedules and Run now belong to monitors (board and monitor pages).
 */
export function WorkspaceHeader({
  project,
  latestStatus,
  runCount,
  newMonitorHref,
  canDelete,
}: {
  project: { id: string; name: string; description: string | null; bu: { slug: string } };
  latestStatus: string | null;
  runCount: number;
  /** Null when the actor cannot create monitors. */
  newMonitorHref: string | null;
  canDelete: boolean;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{project.name}</h1>
          {latestStatus ? <StatusBadge status={latestStatus} size="lg" /> : <span className="text-sm text-muted-foreground">{t.project.noRuns}</span>}
        </div>
        {project.description ? <p className="max-w-prose text-sm text-muted-foreground">{project.description}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {newMonitorHref ? (
          <Link href={newMonitorHref} className={buttonVariants({ size: 'lg' })}>
            <Plus aria-hidden />
            {t.workspace.newMonitor}
          </Link>
        ) : null}
        {canDelete ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="icon-lg" aria-label={t.common.more} title={t.common.more} />}>
              <MoreHorizontal aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem variant="destructive" onClick={() => setDeleteOpen(true)}>
                <Trash2 aria-hidden />
                {t.project.deleteProject}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {canDelete ? <DeleteDialog project={project} runCount={runCount} open={deleteOpen} onOpenChange={setDeleteOpen} /> : null}
    </div>
  );
}
