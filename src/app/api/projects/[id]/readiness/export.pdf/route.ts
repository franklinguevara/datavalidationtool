import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { consume } from '@/lib/rate-limit';
import { readinessPdf, type ReportMeta } from '@/lib/readiness-report';
import { auditCtx } from '@/lib/repos/audit';
import { projectTimezone } from '@/lib/repos/projects';
import { auditReadinessExport, buName, getReadiness } from '@/lib/repos/readiness';
import { authorize, projectScope } from '@/lib/repos/scope';
import { formatDateTime } from '@/lib/format';
import { ServiceError } from '@/lib/projects/errors';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/readiness/export.pdf?flow=` (`readiness:export`, FH §6.2): the readiness report as evidence; audited. */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/readiness/export.pdf'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'readiness:export', await projectScope((await ctx.params).id));
    consume('export', actor.user?.id ?? 'system');
    const tz = await projectTimezone(scope.projectId);
    const now = new Date();
    const view = await getReadiness(scope.projectId, new URL(req.url).searchParams.get('flow')?.slice(0, 63) || undefined, now, tz);
    if (!view.flow || !view.result) throw new ServiceError(409, 'NO_FLOWS', 'This project has no flows');
    await auditReadinessExport(scope, view, 'pdf', auditCtx(actor, req));
    const meta: ReportMeta = { project: scope.projectName, bu: await buName(scope.buId), flow: view.flow.label, windowDays: view.config.windowDays, generatedAt: formatDateTime(now, tz), generatedBy: actor.user?.name ?? 'system' };
    const stamp = now.toISOString().slice(0, 16).replace('T', '_').replace(':', '');
    const name = `dvt-readiness-${view.flow.name}-${stamp}.pdf`;
    return new Response(Buffer.from(await readinessPdf(view.result, meta)), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
