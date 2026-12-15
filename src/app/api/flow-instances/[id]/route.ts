import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { getFlowInstance } from '@/lib/repos/flow-board';
import { authorize, flowInstanceScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/** `GET /api/flow-instances/:id` (`flow:read`, FH §9): order page data — instance, stage events, transitions, triage, differences. */
export async function GET(req: Request, ctx: RouteContext<'/api/flow-instances/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:read', await flowInstanceScope((await ctx.params).id));
    return NextResponse.json(await getFlowInstance(scope.instanceId));
  });
}
