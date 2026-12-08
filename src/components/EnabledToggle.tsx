'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/client-api';

/** Enables/disables a project's schedule (PATCH /api/projects/:id). */
export function EnabledToggle({ projectId, enabled, label, showText = false }: { projectId: string; enabled: boolean; label?: string; showText?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(enabled);
  const [busy, setBusy] = useState(false);
  return (
    <label className="inline-flex items-center gap-2 text-sm">
      <Switch
        checked={value}
        disabled={busy}
        aria-label={label ?? 'Enabled'}
        onCheckedChange={async (next) => {
          setValue(next);
          setBusy(true);
          try {
            await api(`/api/projects/${projectId}`, { method: 'PATCH', body: { enabled: next } });
            router.refresh();
          } catch (e) {
            setValue(!next);
            toast.error(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      {showText ? <span className="text-xs text-muted-foreground">{value ? 'Enabled' : 'Disabled'}</span> : null}
    </label>
  );
}
