import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { deleteProject, getProjectDetail, updateProject } from '@/lib/projects/service';
import { projectPatchSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  return handle(async () => {
    const { id } = await ctx.params;
    const project = await getProjectDetail(id);
    if (!project) return apiError(404, 'NOT_FOUND', 'Project not found');
    return NextResponse.json(project);
  });
}

export async function PATCH(req: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  return handle(async () => {
    const { id } = await ctx.params;
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = projectPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await updateProject(id, parsed.data);
    return NextResponse.json({ ok: true });
  });
}

export async function DELETE(_req: Request, ctx: RouteContext<'/api/projects/[id]'>) {
  return handle(async () => {
    const { id } = await ctx.params;
    await deleteProject(id);
    return new Response(null, { status: 204 });
  });
}
