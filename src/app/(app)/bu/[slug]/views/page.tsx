import Link from 'next/link';
import { ViewEditorButton } from '@/components/ViewEditor';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { env } from '@/lib/env';
import { formatDateTime } from '@/lib/format';
import { listProjects } from '@/lib/repos/projects';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';
import { listViews } from '@/lib/repos/views';

export const dynamic = 'force-dynamic';

/** Saved report views of a BU (P2 §5.4): shared views plus the actor's private ones. */
export default async function ViewsPage({ params }: PageProps<'/bu/[slug]/views'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'view:read', await buScopeBySlug(slug)));
  const views = await listViews(scope.buId, actor.user?.id ?? null);
  const canCreate = can(actor, 'view:create', scope);
  const projects = canCreate ? (await listProjects({ buId: scope.buId, projectIds: null })).map((p) => ({ id: p.id, name: p.name })) : [];
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Saved views</h1>
        {canCreate ? <ViewEditorButton label="New view" buId={scope.buId} buSlug={slug} projects={projects} view={null} /> : null}
      </div>
      {views.length === 0 ? (
        <p className="text-sm text-muted-foreground">No saved views yet.{canCreate ? ' Create one to follow results across runs and projects.' : ''}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Visibility</TableHead>
              <TableHead>Created by</TableHead>
              <TableHead>Updated</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {views.map((v) => (
              <TableRow key={v.id}>
                <TableCell>
                  <Link href={`/bu/${slug}/views/${v.id}`} className="font-medium underline-offset-4 hover:underline">
                    {v.name}
                  </Link>
                  {v.description ? <p className="max-w-md truncate text-xs text-muted-foreground">{v.description}</p> : null}
                </TableCell>
                <TableCell className="text-sm">{v.visibility === 'PRIVATE' ? 'Only me' : 'Business unit'}</TableCell>
                <TableCell className="text-sm">{v.createdBy}</TableCell>
                <TableCell className="text-sm">{formatDateTime(v.updatedAt, env().DVT_DEFAULT_TIMEZONE)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
