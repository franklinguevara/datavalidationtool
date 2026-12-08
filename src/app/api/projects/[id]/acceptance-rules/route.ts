import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { createRule, listRules } from '@/lib/repos/reports';
import { authorize, projectScope } from '@/lib/repos/scope';
import { ruleCreateSchema } from '@/lib/validation/reports';

/** `GET /api/projects/:id/acceptance-rules` (`report:read`). */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/acceptance-rules'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'report:read', await projectScope((await ctx.params).id));
    return NextResponse.json({ rules: await listRules(scope.projectId) });
  });
}

/** `POST /api/projects/:id/acceptance-rules` (`defect:accept`). */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/acceptance-rules'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'defect:accept', await projectScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = ruleCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createRule(scope, parsed.data, auditCtx(actor, req)), { status: 201 });
  });
}
