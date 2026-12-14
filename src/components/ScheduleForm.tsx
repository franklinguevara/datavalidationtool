'use client';

import { CalendarClock, Coins } from 'lucide-react';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { cn } from 'cn';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/NativeSelect';
import { api } from '@/lib/client-api';
import type { SchedulePreviewResponse } from '@/lib/api-types';
import { formatDateTime } from '@/lib/format';
import { EVERY_N_HOURS_OPTIONS, type EveryNHours, type ScheduleConfig } from '@/lib/schedule';
import { scheduleConfigSchema } from '@/lib/validation/schedule';
import { isValidTimezone } from '@/lib/validation/project';

const TYPES: { type: ScheduleConfig['type']; label: string }[] = [
  { type: 'MANUAL', label: 'Manual only' },
  { type: 'DAILY', label: 'Daily' },
  { type: 'TWICE_DAILY', label: 'Twice a day' },
  { type: 'EVERY_N_HOURS', label: 'Every N hours' },
  { type: 'CUSTOM', label: 'Custom cron' },
];

/** Default config when switching type, carrying over what makes sense. */
function switchType(prev: ScheduleConfig, type: ScheduleConfig['type']): ScheduleConfig {
  const first = prev.type === 'DAILY' ? prev.time : prev.type === 'TWICE_DAILY' ? prev.times[0] : '06:00';
  switch (type) {
    case 'MANUAL':
      return { type };
    case 'DAILY':
      return { type, time: first };
    case 'TWICE_DAILY':
      return { type, times: [first, first === '18:00' ? '06:00' : '18:00'] };
    case 'EVERY_N_HOURS':
      return { type, everyHours: 6, minute: 0 };
    case 'CUSTOM':
      return { type, cron: '0 6 * * 1-5' };
  }
}

const noopSubscribe = () => () => {};
let zoneCache: string[] | null = null;
function timeZones(): string[] {
  zoneCache ??= ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')];
  return zoneCache;
}

interface Props {
  value: ScheduleConfig;
  onChange: (v: ScheduleConfig) => void;
  timezone: string;
  onTimezoneChange: (tz: string) => void;
  /** Either side is Snowflake → cost note (SPEC §6.5). */
  snowflake: boolean;
  showErrors?: boolean;
}

export function ScheduleForm({ value, onChange, timezone, onTimezoneChange, snowflake, showErrors }: Props) {
  const id = useId();
  // Client-only list (the server's ICU list may differ → avoid a hydration mismatch).
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const zones = hydrated ? timeZones() : [];

  const parsed = scheduleConfigSchema.safeParse(value);
  const scheduleError = parsed.success ? null : parsed.error.issues[0]?.message;
  const tzOk = isValidTimezone(timezone);

  // A preview only describes the schedule + timezone it was computed for.
  const key = JSON.stringify([value, timezone]);
  const [result, setResult] = useState<{ key: string; data: SchedulePreviewResponse | null; error: string | null } | null>(null);
  const current = parsed.success && tzOk && result?.key === key ? result : null;
  const preview = current?.data ?? null;
  const previewError = current?.error ?? null;

  useEffect(() => {
    if (!parsed.success || !tzOk) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api<SchedulePreviewResponse>('/api/schedule/preview', { body: { schedule: value, timezone }, signal: ctrl.signal })
        .then((r) => setResult({ key, data: r, error: null }))
        .catch((e) => !ctrl.signal.aborted && setResult({ key, data: null, error: e instanceof Error ? e.message : String(e) }));
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the serialized config
  }, [key, tzOk]);

  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">Run</legend>
        <div className="flex flex-wrap gap-2 text-sm">
          {TYPES.map((t) => (
            <label
              key={t.type}
              className={cn(
                'cursor-pointer rounded-full border px-3 py-1.5 font-medium transition-colors hover:border-brand has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand',
                value.type === t.type ? 'border-brand bg-brand-tint text-foreground' : 'bg-surface text-muted-foreground',
              )}
            >
              <input type="radio" className="sr-only" name={`${id}-type`} checked={value.type === t.type} onChange={() => onChange(switchType(value, t.type))} />
              {t.label}
            </label>
          ))}
        </div>
      </fieldset>

      {value.type === 'DAILY' && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-t1`}>Time</Label>
          <Input id={`${id}-t1`} type="time" className="w-36" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} />
        </div>
      )}
      {value.type === 'TWICE_DAILY' && (
        <div className="flex gap-3">
          {[0, 1].map((i) => (
            <div key={i} className="space-y-1">
              <Label htmlFor={`${id}-t${i}`}>{i === 0 ? 'First run' : 'Second run'}</Label>
              <Input
                id={`${id}-t${i}`}
                type="time"
                className="w-36"
                value={value.times[i]}
                onChange={(e) => {
                  const times: [string, string] = [...value.times];
                  times[i] = e.target.value;
                  onChange({ ...value, times });
                }}
              />
            </div>
          ))}
        </div>
      )}
      {value.type === 'EVERY_N_HOURS' && (
        <div className="flex gap-3">
          <div className="space-y-1">
            <Label htmlFor={`${id}-n`}>Every</Label>
            <NativeSelect
              id={`${id}-n`}
              className="w-36"
              value={value.everyHours}
              onChange={(e) => onChange({ ...value, everyHours: Number(e.target.value) as EveryNHours })}
            >
              {EVERY_N_HOURS_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? '1 hour' : `${n} hours`}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-m`}>At minute</Label>
            <Input
              id={`${id}-m`}
              type="number"
              min={0}
              max={59}
              className="w-24"
              value={value.minute}
              onChange={(e) => onChange({ ...value, minute: Math.trunc(Number(e.target.value)) || 0 })}
            />
          </div>
        </div>
      )}
      {value.type === 'CUSTOM' && (
        <div className="space-y-1">
          <Label htmlFor={`${id}-cron`}>Cron expression (minute hour day-of-month month day-of-week)</Label>
          <Input id={`${id}-cron`} className="w-72 font-mono" value={value.cron} onChange={(e) => onChange({ ...value, cron: e.target.value })} />
        </div>
      )}
      {scheduleError && (showErrors || value.type === 'CUSTOM' || value.type === 'TWICE_DAILY') && (
        <p className="text-xs font-medium text-status-fail">{scheduleError}</p>
      )}

      <div className="space-y-1">
        <Label htmlFor={`${id}-tz`}>Timezone</Label>
        <Input
          id={`${id}-tz`}
          list={`${id}-zones`}
          className="w-72"
          value={timezone}
          aria-invalid={!tzOk || undefined}
          onChange={(e) => onTimezoneChange(e.target.value)}
          placeholder="Type to search, e.g. America/Guatemala"
        />
        <datalist id={`${id}-zones`}>
          {zones.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        {!tzOk && <p className="text-xs font-medium text-status-fail">Unknown timezone. Use a name like America/Guatemala.</p>}
      </div>

      {value.type !== 'MANUAL' && preview && (
        <div className="rounded-md border bg-surface-sunken/50 p-3 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <CalendarClock className="size-4 text-brand" aria-hidden />
            Next 5 runs
          </p>
          <ol className="mt-2 space-y-1 pl-6 tabular-nums">
            {preview.nextRuns.map((r) => (
              <li key={r}>{formatDateTime(r, timezone)}</li>
            ))}
          </ol>
        </div>
      )}
      {previewError && <p className="text-xs text-status-fail">{previewError}</p>}

      {snowflake && (
        <p
          role="note"
          className={
            preview?.highFrequency
              ? 'flex items-start gap-2 rounded-md border border-l-4 border-l-status-warning bg-status-warning-bg p-3 text-xs'
              : 'flex items-start gap-2 rounded-md border bg-surface-sunken p-3 text-xs text-muted-foreground'
          }
        >
          <Coins className="mt-px size-4 shrink-0" aria-hidden />
          <span>
          {preview?.highFrequency && <strong>High-frequency schedule. </strong>}
          Each run uses your Snowflake warehouse and consumes credits. Use a small warehouse with auto-suspend for DVT.
          </span>
        </p>
      )}
    </div>
  );
}
