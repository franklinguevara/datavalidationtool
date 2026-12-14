import { NextResponse } from 'next/server';
import { handle, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { NotFoundError } from '@/lib/authz/errors';
import { listDefects } from '@/lib/repos/projects';
import { authorize, checkResultScope } from '@/lib/repos/scope';
import { defectQueryInput, defectQuerySchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** Paginated defects, 50 per page, filterable by type, column, status and effective tier (SPEC §11). */
export async function GET(req: Request, ctx: RouteContext<'/api/runs/[runId]/checks/[checkResultId]/defects'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { runId, checkResultId } = await ctx.params;
    const scope = authorize(actor, 'report:read', await checkResultScope(checkResultId));
    if (scope.runId !== runId) throw new NotFoundError();
    const q = defectQuerySchema.safeParse(defectQueryInput(new URL(req.url).searchParams));
    if (!q.success) return validationError(q.error);
    return NextResponse.json(await listDefects(scope.runId, scope.checkResultId, q.data));
  });
}
