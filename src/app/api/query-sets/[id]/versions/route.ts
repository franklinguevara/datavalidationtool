import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { listQuerySetVersions } from '@/lib/repos/query-sets';
import { authorize, querySetScope } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/** `GET /api/query-sets/:id/versions[?files=1]` (`querySet:read`): history, newest first; files for the diff view. */
export async function GET(req: Request, ctx: RouteContext<'/api/query-sets/[id]/versions'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'querySet:read', await querySetScope((await ctx.params).id));
    const withFiles = new URL(req.url).searchParams.get('files') === '1';
    return NextResponse.json({ versions: await listQuerySetVersions(scope.querySetId, withFiles) });
  });
}
