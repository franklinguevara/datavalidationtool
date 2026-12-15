'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Field } from '@/components/forms/Field';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api, detailLines } from '@/lib/client-api';
import { isValidTimezone, type ProjectTypeValue } from '@/lib/validation/project';

const W = t.wizard;

/**
 * New project (MR §1, §12.2): a project is a workspace, so creating one asks only for its name,
 * description and display time zone. Connections, query sets, rule sets and monitors are added in the
 * workspace it lands on.
 */
export function NewProjectForm({ buId, buSlug, defaultTimezone }: { buId: string; buSlug: string; defaultTimezone: string }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [timezone, setTimezone] = useState(defaultTimezone);
  const [type, setType] = useState<ProjectTypeValue>('MIGRATION_VALIDATION');
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{ message: string; lines: string[] } | null>(null);
  const zones = useMemo(() => (typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []), []);

  const errors = {
    name: name.trim() ? undefined : W.nameRequired,
    timezone: isValidTimezone(timezone.trim()) ? undefined : W.timezoneInvalid,
  };
  const valid = !errors.name && !errors.timezone;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setAttempted(true);
    if (!valid) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const { id } = await api<{ id: string }>('/api/projects', {
        method: 'POST',
        body: { buId, name: name.trim(), description: description.trim() || null, timezone: timezone.trim(), type },
      });
      router.push(`/bu/${buSlug}/projects/${id}?tab=connections`);
      router.refresh();
    } catch (err) {
      setSubmitError({ message: err instanceof Error ? err.message : String(err), lines: detailLines((err as { details?: unknown }).details) });
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="max-w-2xl space-y-5 rounded-md border bg-surface p-6">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{W.type}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(['MIGRATION_VALIDATION', 'PARALLEL_ENVIRONMENT'] as const).map((k) => (
            <label key={k} className="flex cursor-pointer gap-3 rounded-md border p-3 text-sm has-checked:border-brand has-checked:bg-brand-tint/40 has-focus-visible:outline-2 has-focus-visible:outline-brand">
              <input type="radio" name="project-type" value={k} checked={type === k} onChange={() => setType(k)} className="mt-1" aria-describedby={`project-type-${k}-hint`} />
              <span className="space-y-1">
                <span className="block font-medium">{W.types[k].label}</span>
                <span id={`project-type-${k}-hint`} className="block text-muted-foreground">
                  {W.types[k].hint}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <Field label={W.name} id="project-name" required hint={W.nameHint} error={attempted ? errors.name : undefined}>
        <Input id="project-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={120} />
      </Field>
      <Field label={W.description} id="project-description" hint={W.descriptionHint}>
        <Textarea id="project-description" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={2000} />
      </Field>
      <Field label={W.timezone} id="project-timezone" required hint={W.timezoneHint} error={attempted ? errors.timezone : undefined}>
        <Input id="project-timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)} list="project-timezones" autoComplete="off" />
      </Field>
      <datalist id="project-timezones">
        {zones.map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      <p className="text-sm text-muted-foreground">{type === 'PARALLEL_ENVIRONMENT' ? W.nextStepsParallel : W.nextSteps}</p>
      {submitError ? (
        <div role="alert" className="rounded-md border border-status-fail/40 bg-status-fail/5 p-3 text-sm">
          <p className="font-medium">{submitError.message}</p>
          {submitError.lines.length ? (
            <ul className="mt-1 list-disc pl-5">
              {submitError.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="flex justify-end gap-2">
        <Link href={`/bu/${buSlug}/projects`} className={buttonVariants({ variant: 'outline' })}>
          {W.cancel}
        </Link>
        <Button type="submit" disabled={submitting}>
          {submitting ? W.creating : W.create}
        </Button>
      </div>
    </form>
  );
}
