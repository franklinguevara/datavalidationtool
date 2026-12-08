'use client';
import { usePathname, useRouter } from 'next/navigation';
import { ROLE_LABELS } from '@/lib/format';

export interface BuOption {
  slug: string;
  name: string;
  role: keyof typeof ROLE_LABELS | null;
  archived: boolean;
}

/** Top-bar BU switcher (P2 §8.1): the user's BUs with their role; System Admins see every BU. */
export function BuSwitcher({ bus, systemAdmin }: { bus: BuOption[]; systemAdmin: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const current = /^\/bu\/([^/]+)/.exec(pathname)?.[1] ?? '';
  const currentBu = bus.find((b) => b.slug === current);
  if (bus.length === 0) return null;
  return (
    <div className="flex items-center gap-2 text-sm">
      <label htmlFor="bu-switcher" className="text-muted-foreground">
        Business unit
      </label>
      <select
        id="bu-switcher"
        className="h-8 rounded-md border bg-background px-2"
        value={currentBu ? current : ''}
        onChange={(e) => e.target.value && router.push(`/bu/${e.target.value}/projects`)}
      >
        {currentBu ? null : <option value="">Choose…</option>}
        {bus.map((b) => (
          <option key={b.slug} value={b.slug}>
            {b.name}
            {b.archived ? ' (archived)' : ''}
            {b.role ? ` — ${ROLE_LABELS[b.role]}` : systemAdmin ? ' — System Admin' : ''}
          </option>
        ))}
      </select>
    </div>
  );
}
