import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { deleteConnection, getConnection, updateWorkspaceConnection } from '@/lib/repos/connections';
import { authorize, connectionScope } from '@/lib/repos/scope';
import { workspaceConnectionSchema } from '@/lib/validation/connection';

export const dynamic = 'force-dynamic';

/** `GET /api/connections/:id` (`connection:readSummary`): no secrets (`has*` flags). */
export async function GET(req: Request, ctx: RouteContext<'/api/connections/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'connection:readSummary', await connectionScope((await ctx.params).id));
    const c = await getConnection(scope.connectionId);
    if (!c) return apiError(404, 'NOT_FOUND', 'Not found');
    return NextResponse.json(c);
  });
}

/** `PUT /api/connections/:id` (`connection:update`): blank secrets keep the stored ones. */
export async function PUT(req: Request, ctx: RouteContext<'/api/connections/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'connection:update', await connectionScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = workspaceConnectionSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await updateWorkspaceConnection(scope, parsed.data, auditCtx(actor, req));
    return NextResponse.json(await getConnection(scope.connectionId));
  });
}

/** `DELETE /api/connections/:id` (`connection:delete`): 204; 409 CONNECTION_IN_USE while a monitor uses it. */
export async function DELETE(req: Request, ctx: RouteContext<'/api/connections/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'connection:delete', await connectionScope((await ctx.params).id));
    await deleteConnection(scope, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
