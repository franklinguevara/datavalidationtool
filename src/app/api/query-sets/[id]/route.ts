import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { deleteQuerySet, getQuerySet, updateQuerySet } from '@/lib/repos/query-sets';
import { authorize, querySetScope } from '@/lib/repos/scope';
import { querySetUpdateSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** `GET /api/query-sets/:id` (`querySet:read`): files, parsed checks, users. */
export async function GET(req: Request, ctx: RouteContext<'/api/query-sets/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'querySet:read', await querySetScope((await ctx.params).id));
    const q = await getQuerySet(scope.querySetId);
    if (!q) return apiError(404, 'NOT_FOUND', 'Not found');
    return NextResponse.json(q);
  });
}

/** `PUT /api/query-sets/:id` (`querySet:update`): a file change writes the next version. */
export async function PUT(req: Request, ctx: RouteContext<'/api/query-sets/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'querySet:update', await querySetScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = querySetUpdateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await updateQuerySet(scope, parsed.data, auditCtx(actor, req)));
  });
}

/** `DELETE /api/query-sets/:id` (`querySet:delete`): 204; 409 QUERY_SET_IN_USE while monitors use it. */
export async function DELETE(req: Request, ctx: RouteContext<'/api/query-sets/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'querySet:delete', await querySetScope((await ctx.params).id));
    await deleteQuerySet(scope, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
