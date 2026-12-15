'use client';

import { Loader2, Play, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { t } from '@/i18n/en';
import { ApiError, api } from '@/lib/client-api';
import type { MonitorInput } from '@/lib/validation/monitor';
import { customWindowProblem, instantOfTimestamp } from '@/lib/windows';

const M = t.monitors;

/**
 * Enables or pauses a monitor's schedule. `PUT /api/monitors/:id` takes the whole monitor, so the
 * caller passes the stored settings (`monitorToInput`) and only `enabled` changes.
 */
export function MonitorEnabledToggle({ monitorId, name, input, showText = false }: { monitorId: string; name: string; input: MonitorInput; showText?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(input.enabled);
  const [busy, setBusy] = useState(false);
  return (
    <label className="inline-flex items-center gap-2 text-sm">
      <Switch
        checked={value}
        disabled={busy}
        aria-label={M.enableLabel(name)}
        onCheckedChange={async (next) => {
          setValue(next);
          setBusy(true);
          try {
            await api(`/api/monitors/${monitorId}`, { method: 'PUT', body: { ...input, enabled: next } });
            router.refresh();
          } catch (e) {
            setValue(!next);
            toast.error(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      {showText ? <span className="text-xs text-muted-foreground">{value ? M.enabled : M.disabled}</span> : null}
    </label>
  );
}

function runToast(runId: string, runPath: string | undefined, router: ReturnType<typeof useRouter>) {
  toast.success(M.runQueued, runPath ? { action: { label: M.viewRun, onClick: () => router.push(`${runPath}/${runId}`) } } : undefined);
}

function runError(e: unknown) {
  if (e instanceof ApiError && e.code === 'RUN_IN_PROGRESS') toast.error(M.alreadyRunning);
  else toast.error(e instanceof Error ? e.message : String(e));
}

/**
 * Run now (MR §2.2). Without `checks` it starts straight away; with them (the detail page) it opens a
 * dialog for an optional custom window (§2.4, in the monitor's time zone) and a subset of checks.
 * `runPath` is the project's runs path, for the "View run" link.
 */
export function RunNowButton({
  monitorId,
  name,
  timezone,
  checks,
  runPath,
  size = 'sm',
  variant = 'outline',
}: {
  monitorId: string;
  name: string;
  timezone: string;
  checks?: string[];
  runPath?: string;
  size?: 'sm' | 'default';
  variant?: 'outline' | 'default';
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  async function start(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const r = await api<{ runId: string }>(`/api/monitors/${monitorId}/runs`, { body });
      runToast(r.runId, runPath, router);
      setOpen(false);
      router.refresh();
    } catch (e) {
      runError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" size={size} variant={variant} disabled={busy} aria-label={M.runNowLabel(name)} onClick={() => (checks ? setOpen(true) : void start({}))}>
        {busy && !open ? <Loader2 className="animate-spin" aria-hidden /> : <Play aria-hidden />}
        {busy && !open ? M.running : M.runNow}
      </Button>
      {checks ? <RunNowDialog open={open} onOpenChange={setOpen} name={name} timezone={timezone} checks={checks} busy={busy} onStart={start} /> : null}
    </>
  );
}

function RunNowDialog({
  open,
  onOpenChange,
  name,
  timezone,
  checks,
  busy,
  onStart,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  name: string;
  timezone: string;
  checks: string[];
  busy: boolean;
  onStart: (body: Record<string, unknown>) => void;
}) {
  const id = useId();
  const [custom, setCustom] = useState(false);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [subset, setSubset] = useState(false);
  const [picked, setPicked] = useState<string[]>(checks);
  const [error, setError] = useState<string | null>(null);

  function submit() {
    const body: Record<string, unknown> = {};
    if (custom) {
      const s = instantOfTimestamp(start, timezone);
      const e = instantOfTimestamp(end, timezone);
      if (!s || !e) return setError(M.windowStart + ' / ' + M.windowEnd);
      const problem = customWindowProblem({ start: s, end: e }, new Date());
      if (problem) return setError(problem);
      body.window = { start: s.toISOString(), end: e.toISOString() };
    }
    if (subset) {
      if (!picked.length) return setError(t.monitors.wizard.fixErrors(1));
      body.checks = picked;
    }
    setError(null);
    onStart(body);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{M.runNowTitle(name)}</DialogTitle>
          <DialogDescription>{M.runNowBody}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <label className="flex items-center gap-2">
            <Checkbox checked={custom} onCheckedChange={(v) => setCustom(Boolean(v))} />
            {M.customWindow}
          </label>
          {custom ? (
            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className="mb-1 text-xs text-muted-foreground">{M.customWindowHint(timezone)}</legend>
              <div className="space-y-1">
                <Label htmlFor={`${id}-start`}>{M.windowStart}</Label>
                <Input id={`${id}-start`} type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-end`}>{M.windowEnd}</Label>
                <Input id={`${id}-end`} type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
              </div>
            </fieldset>
          ) : null}
          <label className="flex items-center gap-2">
            <Checkbox checked={subset} onCheckedChange={(v) => setSubset(Boolean(v))} />
            {M.someChecks}
          </label>
          {subset ? (
            <fieldset className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-3">
              <legend className="px-1 text-xs text-muted-foreground">{M.pickChecks}</legend>
              {checks.map((c) => (
                <label key={c} className="flex items-center gap-2 font-mono text-xs">
                  <Checkbox checked={picked.includes(c)} onCheckedChange={(v) => setPicked((p) => (v ? [...p, c] : p.filter((x) => x !== c)))} />
                  {c}
                </label>
              ))}
            </fieldset>
          ) : null}
          {error ? (
            <p role="alert" className="text-status-fail">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {M.cancel}
          </Button>
          <Button type="button" disabled={busy} onClick={submit}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Play aria-hidden />}
            {M.startRun}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Delete with confirmation; a 409 (the monitor is running) is shown in the dialog. */
export function DeleteMonitorButton({ monitorId, name, redirectTo }: { monitorId: string; name: string; redirectTo: string }) {
  const router = useRouter();
  const S = M.settings;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button type="button" variant="outline" className="text-status-fail" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden />
        {S.delete}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{S.deleteTitle(name)}</DialogTitle>
            <DialogDescription>{S.deleteBody}</DialogDescription>
          </DialogHeader>
          {error ? (
            <p role="alert" className="text-sm text-status-fail">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {M.cancel}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await api(`/api/monitors/${monitorId}`, { method: 'DELETE' });
                  toast.success(S.deleted);
                  router.push(redirectTo);
                  router.refresh();
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
              {S.delete}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "New monitor" link-button. */
export function NewMonitorLink({ projectPath }: { projectPath: string }) {
  return (
    <Link href={`${projectPath}/monitors/new`} className={buttonVariants()}>
      <Plus aria-hidden />
      {M.newMonitor}
    </Link>
  );
}
