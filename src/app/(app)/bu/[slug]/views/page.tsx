import { Globe2, LayoutDashboard, Lock } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Breadcrumbs } from '@/components/shell/Breadcrumbs';
import { EmptyState } from '@/components/states/EmptyState';
import { ViewEditorButton } from '@/components/ViewEditor';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { env } from '@/lib/env';
import { formatDateTime, formatRelative } from '@/lib/format';
import { buDisplayName } from '@/lib/repos/bus';
import { listProjects } from '@/lib/repos/projects';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';
import { listViews } from '@/lib/repos/views';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.views.title };

const V = t.views;

/** Saved report views of a BU (P2 §5.4): shared views plus the actor's private ones. */
export default async function ViewsPage({ params }: PageProps<'/bu/[slug]/views'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'view:read', await buScopeBySlug(slug)));
  const [views, buName] = await Promise.all([listViews(scope.buId, actor.user?.id ?? null), buDisplayName(scope.buId)]);
  const canCreate = can(actor, 'view:create', scope);
  const projects = canCreate ? (await listProjects({ buId: scope.buId, projectIds: null })).map((p) => ({ id: p.id, name: p.name })) : [];
  const tz = env().DVT_DEFAULT_TIMEZONE;
  return (
    <section className="space-y-6">
      <Breadcrumbs items={[{ label: buName || slug, href: `/bu/${slug}/projects` }, { label: V.title }]} />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{V.title}</h1>
          <p className="max-w-prose text-sm text-muted-foreground">{V.subtitle}</p>
        </div>
        {canCreate && views.length > 0 ? <ViewEditorButton label={V.newView} buId={scope.buId} buSlug={slug} projects={projects} view={null} /> : null}
      </div>
      {views.length === 0 ? (
        <EmptyState
          Icon={LayoutDashboard}
          title={V.emptyTitle}
          action={canCreate ? <ViewEditorButton label={V.newView} buId={scope.buId} buSlug={slug} projects={projects} view={null} /> : null}
        >
          {canCreate ? V.emptyBody : V.emptyReader}
        </EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{V.col.name}</TableHead>
              <TableHead>{V.col.visibility}</TableHead>
              <TableHead>{V.col.createdBy}</TableHead>
              <TableHead>{V.col.updated}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {views.map((v) => (
              <TableRow key={v.id}>
                <TableCell>
                  <Link href={`/bu/${slug}/views/${v.id}`} className="font-semibold text-brand hover:underline">
                    {v.name}
                  </Link>
                  {v.description ? <p className="max-w-md truncate text-xs text-muted-foreground">{v.description}</p> : null}
                </TableCell>
                <TableCell>
                  <span className="inline-flex items-center gap-1.5">
                    {v.visibility === 'PRIVATE' ? <Lock className="size-3.5 text-muted-foreground" aria-hidden /> : <Globe2 className="size-3.5 text-muted-foreground" aria-hidden />}
                    {v.visibility === 'PRIVATE' ? V.private : V.shared}
                  </span>
                </TableCell>
                <TableCell>{v.createdBy}</TableCell>
                <TableCell className="whitespace-nowrap">
                  <span title={formatDateTime(v.updatedAt, tz)}>{formatRelative(v.updatedAt)}</span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
