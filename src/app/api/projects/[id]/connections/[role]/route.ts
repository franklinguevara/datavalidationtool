import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, projectScope } from '@/lib/repos/scope';
import { updateConnection } from '@/lib/repos/projects';
import { connectionUpdateSchema, roleParamSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** Blank secret fields keep the stored values (SPEC §12). */
export async function PUT(req: Request, ctx: RouteContext<'/api/projects/[id]/connections/[role]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id, role: rawRole } = await ctx.params;
    const scope = authorize(actor, 'project:update', await projectScope(id));
    const role = roleParamSchema.safeParse(rawRole.toUpperCase());
    if (!role.success) return apiError(404, 'NOT_FOUND', 'Role must be source or target');
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = connectionUpdateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await updateConnection(scope.projectId, role.data, parsed.data.connection, parsed.data.lastTest, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}
