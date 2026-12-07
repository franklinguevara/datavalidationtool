import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { setCheckDisabled } from '@/lib/projects/service';
import { checkPatchSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request, ctx: RouteContext<'/api/projects/[id]/checks/[checkId]'>) {
  return handle(async () => {
    const { id, checkId } = await ctx.params;
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = checkPatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await setCheckDisabled(id, checkId, parsed.data.disabled);
    return NextResponse.json({ ok: true });
  });
}
