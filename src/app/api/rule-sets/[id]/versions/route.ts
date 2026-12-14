import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { listRuleSetVersions } from '@/lib/repos/rule-sets';
import { authorize, ruleSetScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/** `GET /api/rule-sets/:id/versions` (`ruleSet:read`): every version, newest first, with author and change note. */
export async function GET(req: Request, ctx: RouteContext<'/api/rule-sets/[id]/versions'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'ruleSet:read', await ruleSetScope((await ctx.params).id));
    return NextResponse.json({ versions: await listRuleSetVersions(scope.ruleSetId) });
  });
}
