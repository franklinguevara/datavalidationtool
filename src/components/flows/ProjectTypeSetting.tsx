'use client';

import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n/en';
import { api } from '@/lib/client-api';

const S = t.flows.settings;
type ProjectType = 'MIGRATION_VALIDATION' | 'PARALLEL_ENVIRONMENT';

/** Project type in Settings (FH §1): everyone who sees Settings reads it; a System Admin can change it. */
export function ProjectTypeSetting({ projectId, type, canChange }: { projectId: string; type: ProjectType; canChange: boolean }) {
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState<ProjectType>(type);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <section aria-labelledby={`${id}-h`} className="max-w-2xl space-y-3 rounded-md border bg-surface p-4">
      <div>
        <h2 id={`${id}-h`} className="font-semibold">
          {S.type}
        </h2>
        <p className="text-sm text-muted-foreground">{S.typeIntro}</p>
      </div>
      {canChange ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={S.type} id={`${id}-type`} className="min-w-64">
            <NativeSelect id={`${id}-type`} value={value} onChange={(e) => setValue(e.target.value as ProjectType)}>
              {(['MIGRATION_VALIDATION', 'PARALLEL_ENVIRONMENT'] as const).map((k) => (
                <option key={k} value={k}>
                  {t.wizard.types[k].label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Button
            variant="outline"
            disabled={busy || value === type}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await api(`/api/projects/${projectId}/type`, { method: 'PUT', body: { type: value } });
                toast.success(S.changed);
                router.refresh();
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {busy ? S.changing : S.change}
          </Button>
        </div>
      ) : (
        <p className="text-sm font-medium">{t.wizard.types[type].label}</p>
      )}
      {error ? (
        <p role="alert" className="text-sm font-medium text-status-fail">
          {error}
        </p>
      ) : null}
    </section>
  );
}
