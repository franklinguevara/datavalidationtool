'use client';
import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/client-api';

export interface DirectoryPerson {
  oid: string;
  name: string;
  email: string | null;
  jobTitle: string | null;
  department: string | null;
  enabled: boolean;
}

/**
 * Entra people picker (P2 §3.4): at least 2 characters, debounced 300 ms; name, email, job title,
 * department. Disabled accounts are greyed out and cannot be chosen.
 */
export function PeoplePicker({
  selected,
  onChange,
  multiple = true,
  id = 'people-picker',
}: {
  selected: DirectoryPerson[];
  onChange: (people: DirectoryPerson[]) => void;
  multiple?: boolean;
  id?: string;
}) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<DirectoryPerson[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      setLoading(true);
      api<{ users: DirectoryPerson[] }>(`/api/directory/users?q=${encodeURIComponent(term)}`, { signal: ctrl.signal })
        .then((r) => {
          setResults(r.users);
          setError(null);
        })
        .catch((e) => {
          if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => setLoading(false));
    }, 300);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  // Below 2 characters nothing is searched; stale results and errors are hidden.
  const active = q.trim().length >= 2;
  const shown = active ? results : [];
  const isSelected = (p: DirectoryPerson) => selected.some((s) => s.oid === p.oid);
  const toggle = (p: DirectoryPerson) => {
    if (!p.enabled) return;
    if (isSelected(p)) onChange(selected.filter((s) => s.oid !== p.oid));
    else onChange(multiple ? [...selected, p] : [p]);
  };

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-sm font-medium">
        Search the directory
      </label>
      <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or email (at least 2 characters)" autoComplete="off" />
      {selected.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Selected people">
          {selected.map((p) => (
            <li key={p.oid} className="flex items-center gap-1 rounded-full border bg-muted px-3 py-1 text-xs">
              {p.name}
              <button type="button" className="ml-1 text-muted-foreground hover:text-foreground" aria-label={`Remove ${p.name}`} onClick={() => toggle(p)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {active && error ? <p role="alert" className="text-sm text-status-fail">{error}</p> : null}
      {active && loading ? <p className="text-sm text-muted-foreground">Searching…</p> : null}
      {shown.length > 0 && (
        <ul className="relative max-h-64 divide-y overflow-auto rounded-md border" role="listbox" aria-multiselectable={multiple} aria-label="Directory results">
          {shown.map((p) => (
            <li key={p.oid} role="option" aria-selected={isSelected(p)} aria-disabled={!p.enabled}>
              <button
                type="button"
                disabled={!p.enabled}
                onClick={() => toggle(p)}
                className="flex w-full items-start justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span>
                  <span className="font-medium">{p.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {p.email ?? '—'}
                    {p.jobTitle ? ` · ${p.jobTitle}` : ''}
                    {p.department ? ` · ${p.department}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-xs">{!p.enabled ? 'Disabled in Entra' : isSelected(p) ? 'Selected' : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">The person must also be assigned to the DVT app in Entra to sign in.</p>
    </div>
  );
}
