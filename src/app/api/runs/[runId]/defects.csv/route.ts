import { apiError, handle } from '@/lib/api';
import { getRun } from '@/lib/projects/service';
import { defectsCsv, exportFileName } from '@/lib/runs/export';

export const dynamic = 'force-dynamic';

/** SPEC §11.4: all defects of the run as CSV, streamed. */
export async function GET(_req: Request, ctx: RouteContext<'/api/runs/[runId]/defects.csv'>) {
  return handle(async () => {
    const { runId } = await ctx.params;
    const run = await getRun(runId);
    if (!run) return apiError(404, 'NOT_FOUND', 'Run not found');
    return new Response(defectsCsv(run), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exportFileName(run, 'defects.csv')}"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
