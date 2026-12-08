import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { deleteComment, editComment } from '@/lib/repos/reports';
import { authorize, commentScope } from '@/lib/repos/scope';
import { commentPatchSchema } from '@/lib/validation/reports';

/** `PATCH /api/comments/:id` (`defect:comment`; own comment, within 15 minutes). */
export async function PATCH(req: Request, ctx: RouteContext<'/api/comments/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'defect:comment', await commentScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = commentPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await editComment(scope, parsed.data.body, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}

/** `DELETE /api/comments/:id` (`defect:comment`; own comment, within 15 minutes). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/comments/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'defect:comment', await commentScope((await ctx.params).id));
    await deleteComment(scope, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
