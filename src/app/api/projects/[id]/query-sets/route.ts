import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { createQuerySet, listQuerySets } from '@/lib/repos/query-sets';
import { authorize, projectScope } from '@/lib/repos/scope';
import { querySetCreateSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/query-sets` (`querySet:read`, MR §4.1): names, files, check counts, users. */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/query-sets'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'querySet:read', await projectScope((await ctx.params).id));
    return NextResponse.json({ querySets: await listQuerySets(scope.projectId) });
  });
}

/** `POST /api/projects/:id/query-sets` (`querySet:create`): 201 `{ id }`; 400 with line errors; 409 on a taken name. */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/query-sets'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'querySet:create', await projectScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = querySetCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createQuerySet(scope, parsed.data, auditCtx(actor, req)), { status: 201 });
  });
}
