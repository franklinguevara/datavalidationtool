import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { duplicateProject } from '@/lib/repos/project-duplicate';
import { authorize, buScopeById, projectScope } from '@/lib/repos/scope';
import { projectDuplicateSchema } from '@/lib/validation/project';

/**
 * `POST /api/projects/:id/duplicate` (D-143): `{ name }` → `{ id }`. The source must be visible
 * (`project:read`, else 404) and the actor must be able to create projects in its BU (`project:create`, else 403).
 */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/duplicate'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const source = authorize(actor, 'project:read', await projectScope((await ctx.params).id));
    authorize(actor, 'project:create', await buScopeById(source.buId));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = projectDuplicateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await duplicateProject(source.projectId, parsed.data.name, auditCtx(actor, req)), { status: 201 });
  });
}
