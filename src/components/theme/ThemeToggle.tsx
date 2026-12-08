'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useSyncExternalStore } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

const OPTIONS = [
  { value: 'system', label: 'System', Icon: Monitor },
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
] as const;

const subscribe = () => () => {};

/** §3.1 theme toggle (system / light / dark) for the navy header. Light is the default. */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  // next-themes knows the stored theme only in the browser; render the neutral icon on the server.
  const mounted = useSyncExternalStore(subscribe, () => true, () => false);
  const current = OPTIONS.find((o) => o.value === (mounted ? theme : 'light')) ?? OPTIONS[1];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Theme: ${current.label}`}
        title="Theme"
        className="inline-flex size-9 items-center justify-center rounded-md text-on-navy hover:bg-on-navy/10 focus-visible:outline-on-navy"
      >
        <current.Icon className="size-5" strokeWidth={1.75} aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={mounted ? theme : undefined} onValueChange={(v) => setTheme(String(v))}>
            {OPTIONS.map(({ value, label, Icon }) => (
              <DropdownMenuRadioItem key={value} value={value}>
                <Icon className="size-4" aria-hidden />
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
