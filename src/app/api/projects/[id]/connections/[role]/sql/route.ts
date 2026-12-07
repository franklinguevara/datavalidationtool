import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { uploadSql } from '@/lib/projects/service';
import { roleParamSchema, sqlUploadSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** Upload `.sql` → parse → re-pair checks; returns the parse result (SPEC §12). */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/connections/[role]/sql'>) {
  return handle(async () => {
    const { id, role: rawRole } = await ctx.params;
    const role = roleParamSchema.safeParse(rawRole.toUpperCase());
    if (!role.success) return apiError(404, 'NOT_FOUND', 'Role must be source or target');
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = sqlUploadSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await uploadSql(id, role.data, parsed.data.sqlFile));
  });
}
