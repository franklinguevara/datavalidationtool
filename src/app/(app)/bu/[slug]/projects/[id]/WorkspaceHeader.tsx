'use client';

import { MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { StatusBadge } from '@/components/status';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';

const p = t.project;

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

/** Delete the project after typing its name (its runs go with it). */
export function DeleteDialog({ project, runCount, open, onOpenChange }: { project: { id: string; name: string; bu: { slug: string } }; runCount: number; open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setTyped('');
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{p.deleteTitle(project.name)}</DialogTitle>
          <DialogDescription>{p.deleteBody(runCount)}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="confirm-name">{p.typeName(project.name)}</Label>
          <Input id="confirm-name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t.common.cancel}
          </Button>
          <Button
            variant="destructive"
            disabled={typed !== project.name || deleting}
            onClick={async () => {
              setDeleting(true);
              try {
                await api(`/api/projects/${project.id}`, { method: 'DELETE' });
                toast.success(p.deleted(project.name));
                router.push(`/bu/${project.bu.slug}/projects`);
                router.refresh();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e));
                setDeleting(false);
              }
            }}
          >
            {deleting ? p.deleting : p.deleteProject}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
