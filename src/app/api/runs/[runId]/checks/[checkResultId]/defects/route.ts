import { NextResponse } from 'next/server';
import { handle, validationError } from '@/lib/api';
import { listDefects } from '@/lib/projects/service';
import { defectQuerySchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** Paginated defects, 50 per page, filterable by type and column (SPEC §11). */
export async function GET(req: Request, ctx: RouteContext<'/api/runs/[runId]/checks/[checkResultId]/defects'>) {
  return handle(async () => {
    const { runId, checkResultId } = await ctx.params;
    const q = defectQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!q.success) return validationError(q.error);
    return NextResponse.json(await listDefects(runId, checkResultId, q.data));
  });
}
