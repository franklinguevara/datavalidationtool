import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { createRuleSet, listRuleSets } from '@/lib/repos/rule-sets';
import { authorize, projectScope } from '@/lib/repos/scope';
import { MAX_RULE_SET_BYTES, ruleSetCreateSchema } from '@/lib/validation/rule-set';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/rule-sets` (`ruleSet:read`): name, version, rule count, monitors using each (MR §4.2). */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/rule-sets'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'ruleSet:read', await projectScope((await ctx.params).id));
    return NextResponse.json({ ruleSets: await listRuleSets(scope.projectId) });
  });
}

/** `POST /api/projects/:id/rule-sets` (`ruleSet:create`): 201 `{ id, version, warnings }`; 422 with the YAML errors. */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/rule-sets'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'ruleSet:create', await projectScope((await ctx.params).id));
    const json = await readJson(req, MAX_RULE_SET_BYTES + 16 * 1024);
    if (!json.ok) return json.response;
    const parsed = ruleSetCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createRuleSet(scope, parsed.data, auditCtx(actor, req)), { status: 201 });
  });
}
