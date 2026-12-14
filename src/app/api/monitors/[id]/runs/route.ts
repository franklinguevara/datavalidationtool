import { NextResponse } from 'next/server';
import { apiError, handle, MAX_JSON_BODY_BYTES, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { requestMonitorRun } from '@/lib/jobs/monitor-runs';
import { auditCtx } from '@/lib/repos/audit';
import { listMonitorRuns } from '@/lib/repos/monitors';
import { authorize, monitorScope } from '@/lib/repos/scope';
import { monitorRunNowSchema } from '@/lib/validation/monitor';
import { pageParam } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** `GET /api/monitors/:id/runs` (`monitor:read`): run history, newest first. */
export async function GET(req: Request, ctx: RouteContext<'/api/monitors/[id]/runs'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'monitor:read', await monitorScope((await ctx.params).id));
    return NextResponse.json(await listMonitorRuns(scope.monitorId, pageParam(new URL(req.url).searchParams.get('page'))));
  });
}

/**
 * `POST /api/monitors/:id/runs` (`monitor:run`): Run now, body `{ checks?, window?: { start, end } }`
 * (MR §2.2, §2.4) → 202 `{ runId }`; 409 while the monitor runs; 422 when it cannot run.
 */
export async function POST(req: Request, ctx: RouteContext<'/api/monitors/[id]/runs'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'monitor:run', await monitorScope((await ctx.params).id));
    const json = await readJson(req, MAX_JSON_BODY_BYTES, { allowEmpty: true });
    if (!json.ok) return json.response;
    const parsed = monitorRunNowSchema.safeParse(json.body ?? {});
    if (!parsed.success) return validationError(parsed.error);
    const r = await requestMonitorRun(scope.monitorId, parsed.data, auditCtx(actor, req));
    switch (r.status) {
      case 'QUEUED':
        return NextResponse.json({ runId: r.runId }, { status: 202 });
      case 'BUSY':
        return apiError(409, 'RUN_IN_PROGRESS', 'This monitor is already running', { runningRunId: r.runningRunId });
      case 'INVALID':
        return apiError(422, 'MONITOR_CANNOT_RUN', r.message);
      case 'NOT_FOUND':
        return apiError(404, 'NOT_FOUND', 'Not found');
    }
  });
}
