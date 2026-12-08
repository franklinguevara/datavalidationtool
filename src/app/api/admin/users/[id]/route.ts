import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { requirePermission } from '@/lib/authz/errors';
import { deleteUser, setUserStatus } from '@/lib/repos/users';
import { userPatchSchema } from '@/lib/validation/members';

/** `PATCH /api/admin/users/:id` (`user:manageGlobal`): `{ status: 'ACTIVE' | 'DISABLED' }`. */
export async function PATCH(req: Request, ctx: RouteContext<'/api/admin/users/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    requirePermission(actor, 'user:manageGlobal', {});
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = userPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await setUserStatus((await ctx.params).id, parsed.data.status, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}

/** `DELETE /api/admin/users/:id` (`user:manageGlobal`). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/admin/users/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    requirePermission(actor, 'user:manageGlobal', {});
    await deleteUser((await ctx.params).id, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
