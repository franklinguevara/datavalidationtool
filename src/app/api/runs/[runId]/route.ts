import { NextResponse } from 'next/server';
import { apiError, handle } from '@/lib/api';
import { getRun } from '@/lib/projects/service';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: RouteContext<'/api/runs/[runId]'>) {
  return handle(async () => {
    const { runId } = await ctx.params;
    const run = await getRun(runId);
    if (!run) return apiError(404, 'NOT_FOUND', 'Run not found');
    return NextResponse.json(run);
  });
}
