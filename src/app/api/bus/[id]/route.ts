import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { deleteBu, updateBu } from '@/lib/repos/bus';
import { authorize, buScopeById } from '@/lib/repos/scope';
import { buPatchSchema } from '@/lib/validation/members';

/** `PATCH /api/bus/:id` (`bu:update`): name, description, archive/unarchive. */
export async function PATCH(req: Request, ctx: RouteContext<'/api/bus/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'bu:update', await buScopeById((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = buPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await updateBu(scope.buId, parsed.data, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}

/** `DELETE /api/bus/:id` (`bu:delete`): only without projects (A7). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/bus/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'bu:delete', await buScopeById((await ctx.params).id));
    await deleteBu(scope.buId, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
