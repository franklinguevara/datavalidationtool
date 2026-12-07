import { apiError, handle } from '@/lib/api';
import { getRun } from '@/lib/projects/service';
import { exportFileName, reportJson } from '@/lib/runs/export';

export const dynamic = 'force-dynamic';

/** SPEC §11.4: summary + check results + defects as JSON, streamed. */
export async function GET(_req: Request, ctx: RouteContext<'/api/runs/[runId]/report.json'>) {
  return handle(async () => {
    const { runId } = await ctx.params;
    const run = await getRun(runId);
    if (!run) return apiError(404, 'NOT_FOUND', 'Run not found');
    return new Response(reportJson(run), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exportFileName(run, 'report.json')}"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
