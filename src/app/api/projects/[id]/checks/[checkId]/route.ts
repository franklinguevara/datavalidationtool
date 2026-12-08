import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, projectScope } from '@/lib/repos/scope';
import { setCheckDisabled } from '@/lib/repos/projects';
import { checkPatchSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request, ctx: RouteContext<'/api/projects/[id]/checks/[checkId]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id, checkId } = await ctx.params;
    const scope = authorize(actor, 'project:update', await projectScope(id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = checkPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await setCheckDisabled(scope.projectId, checkId, parsed.data.disabled, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}
