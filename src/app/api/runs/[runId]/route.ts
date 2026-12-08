import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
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
