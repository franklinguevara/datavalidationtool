import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { changeProjectType } from '@/lib/repos/projects';
import { authorize, projectScope } from '@/lib/repos/scope';
import { projectTypeChangeSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/**
 * `PUT /api/projects/:id/type` (`project:changeType`, System Admin; FH §1): `{ type }`. 400 NO_CHANGE for the
 * current type; 409 PROJECT_HAS_FLOWS when going back to migration validation with flow definitions.
 */
export async function PUT(req: Request, ctx: RouteContext<'/api/projects/[id]/type'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'project:changeType', await projectScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = projectTypeChangeSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await changeProjectType(scope.projectId, parsed.data.type, auditCtx(actor, req));
    return NextResponse.json({ ok: true, type: parsed.data.type });
  });
}
