import { NextResponse } from 'next/server';
import { handle, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { getFlowBoard } from '@/lib/repos/flow-board';
import { projectTimezone } from '@/lib/repos/projects';
import { authorize, projectScope } from '@/lib/repos/scope';
import { boardQueryInput, boardQuerySchema } from '@/lib/validation/flow';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/projects/:id/flow-board?flow=&view=&status=&tier=&stage=&system=&state=&rule=&q=&from=&to=&attr.<name>=&page=`
 * (`flow:read`, FH §7, §9): KPIs, funnel per stage, 30-day trend and one page of the work list.
 */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/flow-board'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:read', await projectScope((await ctx.params).id));
    const parsed = boardQuerySchema.safeParse(boardQueryInput(new URL(req.url).searchParams));
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await getFlowBoard(scope.projectId, parsed.data, new Date(), await projectTimezone(scope.projectId)));
  });
}
