import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { removeMember, updateMember } from '@/lib/repos/members';
import { authorize, buScopeById } from '@/lib/repos/scope';
import { memberPatchSchema } from '@/lib/validation/members';

/** `PATCH /api/bus/:id/members/:memberId` (`member:updateRole` / `member:assignProjects`). */
export async function PATCH(req: Request, ctx: RouteContext<'/api/bus/[id]/members/[memberId]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id, memberId } = await ctx.params;
    // member:updateRole and member:assignProjects have the same grants; the member rules check the specific change.
    const scope = authorize(actor, 'member:updateRole', await buScopeById(id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = memberPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await updateMember(actor, scope.buId, memberId, parsed.data, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}

/** `DELETE /api/bus/:id/members/:memberId` (`member:remove`). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/bus/[id]/members/[memberId]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id, memberId } = await ctx.params;
    const scope = authorize(actor, 'member:remove', await buScopeById(id));
    await removeMember(actor, scope.buId, memberId, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
