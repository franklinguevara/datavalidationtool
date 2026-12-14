'use client';

import { CalendarClock, MoreHorizontal, Pause, Play, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { ScheduleForm } from '@/components/ScheduleForm';
import { StatusBadge } from '@/components/status';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { t } from '@/i18n/en';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, ApiError } from '@/lib/client-api';
import type { ScheduleConfig } from '@/lib/schedule';
import { scheduleConfigSchema } from '@/lib/validation/schedule';
import { isValidTimezone } from '@/lib/validation/project';

interface Props {
  project: {
    id: string;
    name: string;
    description: string | null;
    enabled: boolean;
    timezone: string;
    schedule: ScheduleConfig;
    scheduleSummary: string;
    bu: { slug: string };
  };
  snowflake: boolean;
  running: boolean;
  blockedReason: string | null;
  latestStatus: string | null;
  nextRun: string | null;
  runCount: number;
  canManage: boolean;
  canRun: boolean;
}

const p = t.project;

/**
 * Project overview header (DESIGN_SPEC §6.3): name, latest run as a large badge, "Run now" as the
 * one primary action (disabled with a reason while a run is in progress), secondary actions in an
 * overflow menu. The API checks every action again.
 */
export function ProjectHeader({ project, snowflake, running, blockedReason, latestStatus, nextRun, runCount, canManage, canRun }: Props) {
  const router = useRouter();
  const [starting, setStarting] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  async function runNow() {
    setStarting(true);
    try {
      const r = await api<{ runId: string }>(`/api/projects/${project.id}/runs`, { method: 'POST' });
      toast.success(p.runStarted, { action: { label: t.command.view, onClick: () => router.push(`/bu/${project.bu.slug}/projects/${project.id}/runs/${r.runId}`) } });
      router.refresh();
    } catch (e) {
      toast.error(e instanceof ApiError && e.code === 'RUN_IN_PROGRESS' ? p.alreadyRunning : e instanceof Error ? e.message : String(e));
      router.refresh();
    } finally {
      setStarting(false);
    }
  }

  async function setEnabled(enabled: boolean) {
    try {
      await api(`/api/projects/${project.id}`, { method: 'PATCH', body: { enabled } });
      toast.success(enabled ? p.resumed_toast : p.paused_toast);
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  }

  const disabledReason = running ? p.runDisabledRunning : blockedReason;
  const runButton = (
    <Button size="lg" onClick={runNow} disabled={starting || running || Boolean(blockedReason)} aria-describedby={disabledReason ? 'run-disabled-reason' : undefined}>
      <Play aria-hidden />
      {running ? p.running : starting ? p.starting : p.runNow}
    </Button>
  );

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{project.name}</h1>
          {latestStatus ? <StatusBadge status={latestStatus} size="lg" /> : <span className="text-sm text-muted-foreground">{p.noRuns}</span>}
        </div>
        {project.description && <p className="max-w-prose text-sm text-muted-foreground">{project.description}</p>}
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          <CalendarClock className="size-4" aria-hidden />
          {project.enabled ? project.scheduleSummary : p.paused}
          {project.enabled && nextRun ? <span>· {p.nextRun(nextRun)}</span> : null}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {canRun ? (
          disabledReason ? (
            <Tooltip>
              <TooltipTrigger render={<span tabIndex={0} className="rounded-md" />}>{runButton}</TooltipTrigger>
              <TooltipContent id="run-disabled-reason">{disabledReason}</TooltipContent>
            </Tooltip>
          ) : (
            runButton
          )
        ) : null}
        {canManage ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="icon-lg" aria-label={t.common.more} title={t.common.more} />}>
              <MoreHorizontal aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuItem onClick={() => setScheduleOpen(true)}>
                <CalendarClock aria-hidden />
                {p.editSchedule}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setEnabled(!project.enabled)}>
                {project.enabled ? <Pause aria-hidden /> : <Play aria-hidden />}
                {project.enabled ? p.pause : p.resume}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setDeleteOpen(true)}>
                <Trash2 aria-hidden />
                {p.deleteProject}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {canManage ? <EditScheduleDialog project={project} snowflake={snowflake} open={scheduleOpen} onOpenChange={setScheduleOpen} /> : null}
      {canManage ? <DeleteDialog project={project} runCount={runCount} open={deleteOpen} onOpenChange={setDeleteOpen} /> : null}
    </div>
  );
}

function EditScheduleDialog({
  project,
  snowflake,
  open,
  onOpenChange,
}: {
  project: Props['project'];
  snowflake: boolean;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const router = useRouter();
  const [schedule, setSchedule] = useState<ScheduleConfig>(project.schedule);
  const [timezone, setTimezone] = useState(project.timezone);
  const [saving, setSaving] = useState(false);
  const valid = scheduleConfigSchema.safeParse(schedule).success && isValidTimezone(timezone);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setSchedule(project.schedule);
          setTimezone(project.timezone);
        }
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{p.editSchedule}</DialogTitle>
        </DialogHeader>
        <ScheduleForm value={schedule} onChange={setSchedule} timezone={timezone} onTimezoneChange={setTimezone} snowflake={snowflake} showErrors />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t.common.cancel}
          </Button>
          <Button
            disabled={!valid || saving}
            onClick={async () => {
              setSaving(true);
              try {
                await api(`/api/projects/${project.id}`, { method: 'PATCH', body: { schedule, timezone } });
                toast.success(p.scheduleSaved);
                onOpenChange(false);
                router.refresh();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e));
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? p.saving : p.saveSchedule}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteDialog({ project, runCount, open, onOpenChange }: { project: Pick<Props['project'], 'id' | 'name' | 'bu'>; runCount: number; open: boolean; onOpenChange: (o: boolean) => void }) {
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
