import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { softDeleteRuns } from '@/lib/repos/reports';
import { NotFoundError } from '@/lib/authz/errors';
import { getRun } from '@/lib/repos/projects';
import { authorize, runScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: RouteContext<'/api/runs/[runId]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { runId } = await ctx.params;
    const scope = authorize(actor, 'report:read', await runScope(runId));
    const run = await getRun(scope.runId);
    if (!run) throw new NotFoundError();
    return NextResponse.json(run);
  });
}

/** `DELETE /api/runs/:runId` (`report:delete`): soft delete (P2 §5.3). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/runs/[runId]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'report:delete', await runScope((await ctx.params).runId));
    await softDeleteRuns([scope], auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
