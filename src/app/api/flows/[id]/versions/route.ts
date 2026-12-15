import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { listFlowVersions } from '@/lib/repos/flows';
import { authorize, flowScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/** `GET /api/flows/:id/versions` (`flow:read`): every version, newest first, with author and change note. */
export async function GET(req: Request, ctx: RouteContext<'/api/flows/[id]/versions'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:read', await flowScope((await ctx.params).id));
    return NextResponse.json({ versions: await listFlowVersions(scope.flowDefinitionId) });
  });
}
