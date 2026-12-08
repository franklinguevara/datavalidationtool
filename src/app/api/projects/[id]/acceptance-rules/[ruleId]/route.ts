import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { deleteRule, updateRule } from '@/lib/repos/reports';
import { authorize, projectScope } from '@/lib/repos/scope';
import { rulePatchSchema } from '@/lib/validation/reports';

/** `PATCH /api/projects/:id/acceptance-rules/:ruleId` (`defect:accept`): enable/disable, reason, expiry. */
export async function PATCH(req: Request, ctx: RouteContext<'/api/projects/[id]/acceptance-rules/[ruleId]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id, ruleId } = await ctx.params;
    const scope = authorize(actor, 'defect:accept', await projectScope(id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = rulePatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await updateRule(scope, ruleId, parsed.data, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}

/** `DELETE /api/projects/:id/acceptance-rules/:ruleId` (`defect:accept`). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/projects/[id]/acceptance-rules/[ruleId]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id, ruleId } = await ctx.params;
    const scope = authorize(actor, 'defect:accept', await projectScope(id));
    await deleteRule(scope, ruleId, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
