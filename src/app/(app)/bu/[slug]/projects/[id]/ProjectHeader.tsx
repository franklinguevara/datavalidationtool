'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { EnabledToggle } from '@/components/EnabledToggle';
import { ScheduleForm } from '@/components/ScheduleForm';
import { Button } from '@/components/ui/button';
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
}

export function ProjectHeader({ project, snowflake, running, blockedReason }: Props) {
  const router = useRouter();
  const [starting, setStarting] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  async function runNow() {
    setStarting(true);
    try {
      await api<{ runId: string }>(`/api/projects/${project.id}/runs`, { method: 'POST' });
      toast.success('Run started');
      router.refresh();
    } catch (e) {
      toast.error(e instanceof ApiError && e.code === 'RUN_IN_PROGRESS' ? 'A run is already in progress' : e instanceof Error ? e.message : String(e));
      router.refresh();
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold">{project.name}</h1>
        {project.description && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{project.description}</p>}
        <p className="mt-1 text-sm text-muted-foreground">Schedule: {project.scheduleSummary}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <EnabledToggle projectId={project.id} enabled={project.enabled} label="Schedule enabled" />
        <Button onClick={runNow} disabled={starting || running || Boolean(blockedReason)} title={blockedReason ?? undefined}>
          {running ? 'Running…' : starting ? 'Starting…' : 'Run now'}
        </Button>
        <Button variant="outline" onClick={() => setScheduleOpen(true)}>
          Edit schedule
        </Button>
        <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
          Delete
        </Button>
      </div>
      <EditScheduleDialog project={project} snowflake={snowflake} open={scheduleOpen} onOpenChange={setScheduleOpen} />
      <DeleteDialog project={project} open={deleteOpen} onOpenChange={setDeleteOpen} />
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
          <DialogTitle>Edit schedule</DialogTitle>
        </DialogHeader>
        <ScheduleForm value={schedule} onChange={setSchedule} timezone={timezone} onTimezoneChange={setTimezone} snowflake={snowflake} showErrors />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!valid || saving}
            onClick={async () => {
              setSaving(true);
              try {
                await api(`/api/projects/${project.id}`, { method: 'PATCH', body: { schedule, timezone } });
                toast.success('Schedule saved');
                onOpenChange(false);
                router.refresh();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e));
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? 'Saving…' : 'Save schedule'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ project, open, onOpenChange }: { project: Props['project']; open: boolean; onOpenChange: (o: boolean) => void }) {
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
          <DialogTitle>Delete project</DialogTitle>
          <DialogDescription>
            This deletes the project, its connections, checks and all run history, and removes its schedule. It cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <Label htmlFor="confirm-name">
            Type <strong>{project.name}</strong> to confirm
          </Label>
          <Input id="confirm-name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={typed !== project.name || deleting}
            onClick={async () => {
              setDeleting(true);
              try {
                await api(`/api/projects/${project.id}`, { method: 'DELETE' });
                toast.success(`Deleted ${project.name}`);
                router.push(`/bu/${project.bu.slug}/projects`);
                router.refresh();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : String(e));
                setDeleting(false);
              }
            }}
          >
            {deleting ? 'Deleting…' : 'Delete project'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
