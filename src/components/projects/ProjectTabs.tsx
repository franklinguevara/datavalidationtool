'use client';

import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';

export interface TabDef {
  value: string;
  label: string;
  count?: number;
  content: React.ReactNode;
}

/**
 * Project overview tabs (§6.3): Runs (default) · Checks · Accepted differences · Settings. The
 * selected tab is kept in the URL (?tab=) so it survives refreshes and can be shared.
 */
export function ProjectTabs({ tabs, initial }: { tabs: TabDef[]; initial?: string }) {
  const value = tabs.some((t) => t.value === initial) ? initial : tabs[0]?.value;
  return (
    <TabsPrimitive.Root
      defaultValue={value}
      onValueChange={(v) => {
        const u = new URL(window.location.href);
        if (v === tabs[0]?.value) u.searchParams.delete('tab');
        else u.searchParams.set('tab', String(v));
        window.history.replaceState(window.history.state, '', u);
      }}
      className="space-y-4"
    >
      <TabsPrimitive.List className="relative flex gap-1 overflow-x-auto border-b">
        {tabs.map((t) => (
          <TabsPrimitive.Tab
            key={t.value}
            value={t.value}
            className="relative -mb-px inline-flex h-10 items-center gap-2 border-b-2 border-transparent px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground data-active:border-brand data-active:text-foreground"
          >
            {t.label}
            {t.count !== undefined ? <span className="rounded-full bg-surface-sunken px-1.5 text-xs tabular-nums">{t.count}</span> : null}
          </TabsPrimitive.Tab>
        ))}
      </TabsPrimitive.List>
      {tabs.map((t) => (
        <TabsPrimitive.Panel key={t.value} value={t.value} className="space-y-4">
          {t.content}
        </TabsPrimitive.Panel>
      ))}
    </TabsPrimitive.Root>
  );
}
