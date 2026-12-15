import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { monitorNextRuns } from '@/lib/repos/monitors';
import { authorize, monitorScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/** `GET /api/monitors/:id/next-runs` (`monitor:read`): next 5 run times and the window each binds (MR §13). */
export async function GET(req: Request, ctx: RouteContext<'/api/monitors/[id]/next-runs'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'monitor:read', await monitorScope((await ctx.params).id));
    return NextResponse.json(await monitorNextRuns(scope.monitorId));
  });
}
