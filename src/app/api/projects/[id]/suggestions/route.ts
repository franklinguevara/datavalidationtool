import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { authorize, projectScope } from '@/lib/repos/scope';
import { listSuggestions } from '@/lib/repos/suggestions';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/projects/:id/suggestions` (`suggestion:review`, MR §9.4): open, snoozed and dismissed rule
 * suggestions with examples, impact preview and proposed positions; recently accepted ones; and the groups
 * where analysts' decisions disagree.
 */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/suggestions'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'suggestion:review', await projectScope((await ctx.params).id));
    return NextResponse.json(await listSuggestions(scope.projectId));
  });
}
