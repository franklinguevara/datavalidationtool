import { NextResponse } from 'next/server';
import { apiError, handle } from '@/lib/api';
import { requestManualRun } from '@/lib/jobs/run-now';
import { listRuns } from '@/lib/projects/service';
import { prisma } from '@/lib/db';
import { pageParam } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** Run now → 202 `{ runId }`; 409 while a run is in progress (SPEC §7.2). */
export async function POST(_req: Request, ctx: RouteContext<'/api/projects/[id]/runs'>) {
  return handle(async () => {
    const { id } = await ctx.params;
    const r = await requestManualRun(id);
    switch (r.status) {
      case 'QUEUED':
        return NextResponse.json({ runId: r.runId }, { status: 202 });
      case 'BUSY':
        return apiError(409, 'RUN_IN_PROGRESS', 'A run is already in progress for this project', { runningRunId: r.runningRunId });
      case 'INVALID':
        return apiError(422, 'CHECKS_INVALID', r.message);
      case 'NOT_FOUND':
        return apiError(404, 'NOT_FOUND', 'Project not found');
    }
  });
}

export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/runs'>) {
  return handle(async () => {
    const { id } = await ctx.params;
    if (!(await prisma.project.findUnique({ where: { id }, select: { id: true } }))) {
      return apiError(404, 'NOT_FOUND', 'Project not found');
    }
    const page = pageParam(new URL(req.url).searchParams.get('page'));
    return NextResponse.json(await listRuns(id, page));
  });
}
