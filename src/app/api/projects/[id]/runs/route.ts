import { NextResponse } from 'next/server';
import { apiError, handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { requestProjectRun } from '@/lib/jobs/monitor-runs';
import { listRuns } from '@/lib/repos/projects';
import { authorize, projectScope } from '@/lib/repos/scope';
import { pageParam } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/**
 * Run now → 202 `{ runId, runIds }`: every enabled monitor of the project starts (MR §13); `runId` is the
 * first. 409 only when every monitor is already running (SPEC §7.2). Needs `report:run` (P2 §5.1).
 */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/runs'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id } = await ctx.params;
    const scope = authorize(actor, 'report:run', await projectScope(id));
    const r = await requestProjectRun(scope.projectId, auditCtx(actor, req));
    switch (r.status) {
      case 'QUEUED':
        return NextResponse.json({ runId: r.runIds[0], runIds: r.runIds, busyRunIds: r.busy }, { status: 202 });
      case 'BUSY':
        return apiError(409, 'RUN_IN_PROGRESS', 'A run is already in progress for this project', { runningRunId: r.runningRunId });
      case 'INVALID':
        return apiError(422, 'CHECKS_INVALID', r.message);
      case 'NOT_FOUND':
        return apiError(404, 'NOT_FOUND', 'Not found');
    }
  });
}

export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/runs'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id } = await ctx.params;
    const scope = authorize(actor, 'report:read', await projectScope(id));
    const page = pageParam(new URL(req.url).searchParams.get('page'));
    return NextResponse.json(await listRuns(scope.projectId, page));
  });
}
