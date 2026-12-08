import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { moveProject } from '@/lib/repos/projects';
import { authorize, projectScope } from '@/lib/repos/scope';
import { projectMoveSchema } from '@/lib/validation/members';

/** `POST /api/projects/:id/move` (`project:move`, System Admin): `{ buId }`. */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/move'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'project:move', await projectScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = projectMoveSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await moveProject(scope.projectId, parsed.data.buId, auditCtx(actor, req)));
  });
}
