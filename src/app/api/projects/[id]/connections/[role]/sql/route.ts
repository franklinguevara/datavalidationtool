import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, projectScope } from '@/lib/repos/scope';
import { uploadSql } from '@/lib/repos/projects';
import { roleParamSchema, sqlUploadSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** Upload `.sql` → parse → re-pair checks; returns the parse result (SPEC §12). */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/connections/[role]/sql'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const { id, role: rawRole } = await ctx.params;
    const scope = authorize(actor, 'project:update', await projectScope(id));
    const role = roleParamSchema.safeParse(rawRole.toUpperCase());
    if (!role.success) return apiError(404, 'NOT_FOUND', 'Role must be source or target');
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = sqlUploadSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await uploadSql(scope.projectId, role.data, parsed.data.sqlFile, auditCtx(actor, req)));
  });
}
