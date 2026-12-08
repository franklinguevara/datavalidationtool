import { Building2, FolderKanban, LayoutDashboard, ScrollText, Settings2, ShieldCheck, Trash2, UserCog, Users, type LucideIcon } from 'lucide-react';
import { t } from '@/i18n/en';

export interface NavItem {
  href: string;
  label: string;
  Icon: LucideIcon;
  /** Exact match only (for /admin, whose children are other items). */
  exact?: boolean;
}

export interface NavAccess {
  memberBus: string[];
  auditBus: string[];
  systemAdmin: boolean;
}

/** Sidebar items (§4.1): only items the user may open. Visibility only; every page checks again. */
export function navSections(slug: string | undefined, access: NavAccess): { label?: string; items: NavItem[] }[] {
  const n = t.shell.nav;
  const main: NavItem[] = slug
    ? [
        { href: `/bu/${slug}/projects`, label: n.projects, Icon: FolderKanban },
        { href: `/bu/${slug}/views`, label: n.views, Icon: LayoutDashboard },
        ...(access.memberBus.includes(slug) ? [{ href: `/bu/${slug}/members`, label: n.members, Icon: Users }] : []),
        ...(access.auditBus.includes(slug) ? [{ href: `/bu/${slug}/audit`, label: n.audit, Icon: ScrollText }] : []),
      ]
    : [{ href: '/', label: n.projects, Icon: FolderKanban, exact: true }];
  const sections: { label?: string; items: NavItem[] }[] = [{ items: main }];
  if (access.systemAdmin) {
    sections.push({
      label: n.admin,
      items: [
        { href: '/admin/bus', label: n.adminBus, Icon: Building2 },
        { href: '/admin/users', label: n.adminUsers, Icon: UserCog },
        { href: '/admin/system-admins', label: n.adminSystemAdmins, Icon: ShieldCheck },
        { href: '/admin/deleted-reports', label: n.adminDeleted, Icon: Trash2 },
        { href: '/admin/audit', label: n.adminAudit, Icon: ScrollText },
        { href: '/admin', label: n.adminStatus, Icon: Settings2, exact: true },
      ],
    });
  }
  return sections;
}

export const isActive = (pathname: string, item: NavItem) => (item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`));

export const buSlugFrom = (pathname: string) => /^\/bu\/([^/]+)/.exec(pathname)?.[1];
