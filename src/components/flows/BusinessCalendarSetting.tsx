'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';
import { isValidTimezone } from '@/lib/validation/project';

const C = t.flows.calendar;

export interface CalendarView {
  workdays: number[];
  holidays: string[];
  timezone: string;
  triageDelayed: boolean;
  isDefault: boolean;
}

/**
 * Triage settings in Settings (FH §5, §6.1): the business calendar that sets triage due dates (workdays,
 * holidays, zone) and whether Delayed orders also open triage. `flow:edit` changes them; audited.
 */
export function BusinessCalendarSetting({ projectId, calendar, canEdit }: { projectId: string; calendar: CalendarView; canEdit: boolean }) {
  const id = useId();
  const router = useRouter();
  const [workdays, setWorkdays] = useState<number[]>(calendar.workdays);
  const [holidays, setHolidays] = useState(calendar.holidays.join('\n'));
  const [timezone, setTimezone] = useState(calendar.timezone);
  const [delayed, setDelayed] = useState(calendar.triageDelayed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const holidayList = holidays
    .split(/[\s,]+/)
    .map((h) => h.trim())
    .filter(Boolean);
  const badHoliday = holidayList.find((h) => !/^\d{4}-\d{2}-\d{2}$/.test(h));
  const tzOk = isValidTimezone(timezone.trim());

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/projects/${projectId}/business-calendar`, { method: 'PUT', body: { workdays, holidays: holidayList, timezone: timezone.trim(), triageDelayed: delayed } });
      toast.success(C.saved);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${id}-h`} className="max-w-2xl space-y-3 rounded-md border bg-surface p-4">
      <div>
        <h2 id={`${id}-h`} className="font-semibold">
          {C.heading}
        </h2>
        <p className="text-sm text-muted-foreground">{C.intro}</p>
        {calendar.isDefault ? <p className="text-xs text-muted-foreground">{C.default}</p> : null}
      </div>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className="space-y-1" disabled={!canEdit}>
          <legend className="text-sm font-medium">{C.workdays}</legend>
          <div className="flex flex-wrap gap-3">
            {[1, 2, 3, 4, 5, 6, 7].map((d) => (
              <label key={d} className="inline-flex items-center gap-1.5 text-sm">
                <input type="checkbox" className="size-4 accent-[var(--brand-primary)]" checked={workdays.includes(d)} onChange={(e) => setWorkdays(e.target.checked ? [...workdays, d].sort() : workdays.filter((x) => x !== d))} />
                {C.days[d]}
              </label>
            ))}
          </div>
        </fieldset>
        <Field label={C.holidays} id={`${id}-holidays`} hint={C.holidaysHint} error={badHoliday ? `${badHoliday}: ${C.holidaysHint}` : undefined}>
          <Textarea id={`${id}-holidays`} rows={3} value={holidays} disabled={!canEdit} className="font-mono text-xs" onChange={(e) => setHolidays(e.target.value)} />
        </Field>
        <Field label={C.timezone} id={`${id}-tz`} error={tzOk ? undefined : t.wizard.timezoneInvalid}>
          <Input id={`${id}-tz`} value={timezone} disabled={!canEdit} onChange={(e) => setTimezone(e.target.value)} />
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--brand-primary)]" checked={delayed} disabled={!canEdit} onChange={(e) => setDelayed(e.target.checked)} />
          <span>
            {C.delayed}
            <span className="block text-xs text-muted-foreground">{C.delayedHint}</span>
          </span>
        </label>
        {error ? (
          <p role="alert" className="text-sm font-medium text-status-fail">
            {error}
          </p>
        ) : null}
        {canEdit ? (
          <Button type="submit" disabled={busy || !workdays.length || Boolean(badHoliday) || !tzOk}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {busy ? C.saving : C.save}
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">{C.readOnly}</p>
        )}
      </form>
    </section>
  );
}
