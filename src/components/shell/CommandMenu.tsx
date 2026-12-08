'use client';

import { FolderKanban, Play, Search } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/i18n/en';
import { api, ApiError } from '@/lib/client-api';
import { buSlugFrom, navSections, type NavAccess } from './nav';

interface ProjectItem {
  id: string;
  name: string;
}

/** True while the user is typing somewhere: shortcuts must never fire then (§6.9). */
function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/**
 * §6.9 command menu (Ctrl/⌘ K) and keyboard shortcuts: `/` focuses the page search, `g p` goes to
 * projects, `?` shows the shortcut list. "Run now" is offered only where the user's role allows it;
 * the API checks again (hiding is never the check).
 */
export function CommandMenu({ access, runnableBus }: { access: NavAccess; runnableBus: string[] }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [projects, setProjects] = useState<ProjectItem[] | null>(null);
  const loadedFor = useRef<string | null>(null);
  const slug = buSlugFrom(pathname);
  const projectId = /^\/bu\/[^/]+\/projects\/([^/]+)/.exec(pathname)?.[1];
  const currentProject = projects?.find((p) => p.id === projectId);

  const load = useCallback(() => {
    if (!slug || loadedFor.current === slug) return;
    loadedFor.current = slug;
    api<{ projects: ProjectItem[] }>(`/api/projects?bu=${encodeURIComponent(slug)}`)
      .then((r) => setProjects(r.projects))
      .catch(() => setProjects([]));
  }, [slug]);

  useEffect(() => {
    let pendingG = false;
    let gTimer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        load();
        setOpen((o) => !o);
        return;
      }
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        const search = document.querySelector<HTMLInputElement>('[data-page-search]');
        e.preventDefault();
        if (search) search.focus();
        else {
          load();
          setOpen(true);
        }
      } else if (e.key === '?') {
        e.preventDefault();
        setHelp(true);
      } else if (e.key === 'g') {
        pendingG = true;
        clearTimeout(gTimer);
        gTimer = setTimeout(() => (pendingG = false), 1000);
      } else if (e.key === 'p' && pendingG) {
        pendingG = false;
        router.push(slug ? `/bu/${slug}/projects` : '/');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(gTimer);
    };
  }, [load, router, slug]);

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  async function runNow(p: ProjectItem) {
    setOpen(false);
    try {
      const r = await api<{ runId: string }>(`/api/projects/${p.id}/runs`, { method: 'POST' });
      toast.success(t.command.runStarted, {
        description: p.name,
        action: { label: t.command.view, onClick: () => router.push(`/bu/${slug}/projects/${p.id}/runs/${r.runId}`) },
      });
      router.refresh();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : String(err));
    }
  }

  const sections = navSections(slug, access);
  const canRun = !!slug && runnableBus.includes(slug);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          load();
          setOpen(true);
        }}
        className="hidden h-9 w-64 items-center gap-2 rounded-md bg-on-navy/10 px-3 text-sm text-on-navy-muted hover:bg-on-navy/15 focus-visible:outline-on-navy lg:flex"
      >
        <Search className="size-4" aria-hidden />
        <span className="flex-1 text-left">{t.command.open}</span>
        <kbd className="rounded-sm border border-on-navy/25 px-1.5 font-sans text-xs">{t.command.shortcut}</kbd>
      </button>
      <button
        type="button"
        aria-label={t.command.open}
        onClick={() => {
          load();
          setOpen(true);
        }}
        className="inline-flex size-9 items-center justify-center rounded-md text-on-navy hover:bg-on-navy/10 focus-visible:outline-on-navy lg:hidden"
      >
        <Search className="size-5" strokeWidth={1.75} aria-hidden />
      </button>

      <CommandDialog open={open} onOpenChange={setOpen} title={t.command.open} description={t.command.placeholder}>
        <CommandInput placeholder={t.command.placeholder} />
        <CommandList>
          <CommandEmpty>{t.command.empty}</CommandEmpty>
          {currentProject && canRun ? (
            <>
              <CommandGroup heading={t.command.actions}>
                <CommandItem value={`run ${currentProject.name}`} onSelect={() => runNow(currentProject)}>
                  <Play aria-hidden />
                  {t.command.runNow(currentProject.name)}
                </CommandItem>
              </CommandGroup>
              <CommandSeparator />
            </>
          ) : null}
          {projects && projects.length ? (
            <CommandGroup heading={t.command.projects}>
              {projects.map((p) => (
                <CommandItem key={p.id} value={`project ${p.name}`} onSelect={() => go(`/bu/${slug}/projects/${p.id}`)}>
                  <FolderKanban aria-hidden />
                  {p.name}
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          <CommandGroup heading={t.command.goTo}>
            {sections.flatMap((s) =>
              s.items.map((item) => (
                <CommandItem key={item.href} value={`go ${item.label}`} onSelect={() => go(item.href)}>
                  <item.Icon aria-hidden />
                  {item.label}
                </CommandItem>
              )),
            )}
          </CommandGroup>
        </CommandList>
      </CommandDialog>

      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t.command.shortcutsTitle}</DialogTitle>
          </DialogHeader>
          <dl className="divide-y text-sm">
            {t.command.shortcuts.map((s) => (
              <div key={s.label} className="flex items-center justify-between py-2">
                <dt>{s.label}</dt>
                <dd className="flex gap-1">
                  {s.keys.map((k) => (
                    <kbd key={k} className="min-w-6 rounded-sm border border-border-strong bg-surface-sunken px-1.5 text-center font-sans text-xs">
                      {k}
                    </kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </>
  );
}
