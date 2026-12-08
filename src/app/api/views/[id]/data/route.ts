import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { authorize, viewScope } from '@/lib/repos/scope';
import { viewForActor } from '@/lib/repos/views';

/** `GET /api/views/:id/data` (`view:read`): the five widgets, limited to projects the actor may read. */
export async function GET(req: Request, ctx: RouteContext<'/api/views/[id]/data'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'view:read', await viewScope((await ctx.params).id, actor.user?.id ?? null));
    const { data, projects } = await viewForActor(actor, scope);
    return NextResponse.json({ ...data, projects });
  });
}
