import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { can } from '@/lib/authz/can';
import { NotFoundError } from '@/lib/authz/errors';
import { deleteProject, getProjectDetail, readerProjectView, updateProject } from '@/lib/repos/projects';
import { authorize, projectScope } from '@/lib/repos/scope';
import { projectPatchSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id } = await ctx.params;
    const scope = authorize(actor, 'project:read', await projectScope(id));
    const project = await getProjectDetail(scope.projectId);
    if (!project) throw new NotFoundError();
    // Readers get the read-only overview: no check SQL, connection summary only (P2 §1.3, C8).
    return NextResponse.json(can(actor, 'project:update', scope) ? project : readerProjectView(project));
  });
}

export async function PATCH(req: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id } = await ctx.params;
    const scope = authorize(actor, 'project:update', await projectScope(id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = projectPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await updateProject(scope.projectId, parsed.data, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(req: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id } = await ctx.params;
    const scope = authorize(actor, 'project:delete', await projectScope(id));
    await deleteProject(scope.projectId, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
