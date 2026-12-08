import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx, auditNow } from '@/lib/repos/audit';
import { NotFoundError } from '@/lib/authz/errors';
import { getRun } from '@/lib/repos/projects';
import { authorize, runScope } from '@/lib/repos/scope';
import { exportFileName, reportJson } from '@/lib/runs/export';
import { consume } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/** SPEC §11.4 export, streamed. Needs `report:export` (P2 §1.3). */
export async function GET(req: Request, ctx: RouteContext<'/api/runs/[runId]/report.json'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { runId } = await ctx.params;
    const scope = authorize(actor, 'report:export', await runScope(runId));
    consume('export', actor.user?.id ?? 'system');
    const run = await getRun(scope.runId);
    if (!run) throw new NotFoundError();
    // Audited before the file is sent (P2 §6 report.exported).
    await auditNow({
      ...auditCtx(actor, req),
      action: 'report.exported',
      buId: scope.buId,
      target: { type: 'run', id: scope.runId, label: `${scope.projectName} / ${run.startedAt}` },
      details: { format: 'json' },
    });
    return new Response(reportJson(run), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exportFileName(run, 'report.json')}"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
