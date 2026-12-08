import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { NotFoundError } from '@/lib/authz/errors';
import { getRun } from '@/lib/repos/projects';
import { authorize, runScope } from '@/lib/repos/scope';
import { exportFileName, defectsCsv } from '@/lib/runs/export';

export const dynamic = 'force-dynamic';

/** SPEC §11.4 export, streamed. Needs `report:export` (P2 §1.3). */
export async function GET(req: Request, ctx: RouteContext<'/api/runs/[runId]/defects.csv'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { runId } = await ctx.params;
    const scope = authorize(actor, 'report:export', await runScope(runId));
    const run = await getRun(scope.runId);
    if (!run) throw new NotFoundError();
    return new Response(defectsCsv(run), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exportFileName(run, 'defects.csv')}"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
