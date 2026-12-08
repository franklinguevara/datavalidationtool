import { handle, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx, auditNow } from '@/lib/repos/audit';
import { authorize, viewScope } from '@/lib/repos/scope';
import { viewCsv, viewForActor } from '@/lib/repos/views';
import { viewExportQuerySchema } from '@/lib/validation/views';
import { consume } from '@/lib/rate-limit';

/**
 * `GET /api/views/:id/export.csv?widget=latestStatus|runsList` (`view:read`; a Reader's CSV holds
 * only assigned projects). Audited as `report.exported` with the view as target.
 */
export async function GET(req: Request, ctx: RouteContext<'/api/views/[id]/export.csv'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'view:read', await viewScope((await ctx.params).id, actor.user?.id ?? null));
    consume('export', actor.user?.id ?? 'system');
    const q = viewExportQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!q.success) return validationError(q.error);
    const { view, data, projects } = await viewForActor(actor, scope, { runsLimit: Number.POSITIVE_INFINITY });
    await auditNow({
      ...auditCtx(actor, req),
      action: 'report.exported',
      buId: scope.buId,
      target: { type: 'view', id: view.id, label: view.name },
      details: { format: 'csv', widget: q.data.widget, projects: projects.shown, rows: q.data.widget === 'runsList' ? data.runsList.length : data.latest.length },
    });
    const slug = view.name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').toLowerCase().slice(0, 60) || 'view';
    return new Response(viewCsv(data, q.data.widget), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="dvt-view-${slug}-${q.data.widget === 'runsList' ? 'runs' : 'latest'}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
