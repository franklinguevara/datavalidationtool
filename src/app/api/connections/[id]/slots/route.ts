import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { connectionSlots } from '@/lib/repos/connections';
import { authorize, connectionScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/** `GET /api/connections/:id/slots` (`connection:readSummary`, MR §3): live slot usage. */
export async function GET(req: Request, ctx: RouteContext<'/api/connections/[id]/slots'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'connection:readSummary', await connectionScope((await ctx.params).id));
    return NextResponse.json(await connectionSlots(scope.connectionId));
  });
}
