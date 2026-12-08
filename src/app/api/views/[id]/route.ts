import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, viewScope } from '@/lib/repos/scope';
import { deleteView, getView, updateView } from '@/lib/repos/views';
import { viewPatchSchema } from '@/lib/validation/views';

/** `GET /api/views/:id` (`view:read`): the definition. */
export async function GET(req: Request, ctx: RouteContext<'/api/views/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'view:read', await viewScope((await ctx.params).id, actor.user?.id ?? null));
    return NextResponse.json(await getView(scope.viewId));
  });
}

/** `PATCH /api/views/:id` (`view:update`). */
export async function PATCH(req: Request, ctx: RouteContext<'/api/views/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'view:update', await viewScope((await ctx.params).id, actor.user?.id ?? null));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = viewPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await updateView(scope, parsed.data, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}

/** `DELETE /api/views/:id` (`view:delete`). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/views/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'view:delete', await viewScope((await ctx.params).id, actor.user?.id ?? null));
    await deleteView(scope, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
