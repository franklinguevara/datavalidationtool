import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { matchReport } from '@/lib/repos/rule-sets';
import { authorize, runScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/** `GET /api/runs/:runId/match-report` (`report:read`, §7.3): match statistics per check. */
export async function GET(req: Request, ctx: RouteContext<'/api/runs/[runId]/match-report'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'report:read', await runScope((await ctx.params).runId));
    return NextResponse.json({ checks: await matchReport(scope.runId) });
  });
}
