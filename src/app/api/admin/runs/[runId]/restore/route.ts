import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { restoreRun } from '@/lib/repos/reports';
import { authorize, runScope } from '@/lib/repos/scope';

/** `POST /api/admin/runs/:runId/restore` (`report:restore`, System Admin), within the retention window. */
export async function POST(req: Request, ctx: RouteContext<'/api/admin/runs/[runId]/restore'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'report:restore', await runScope((await ctx.params).runId), { includeDeleted: true });
    await restoreRun(scope, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}
