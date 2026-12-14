import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { deleteRuleSet, getRuleSet, updateRuleSet } from '@/lib/repos/rule-sets';
import { authorize, ruleSetScope } from '@/lib/repos/scope';
import { MAX_RULE_SET_BYTES, ruleSetUpdateSchema } from '@/lib/validation/rule-set';

export const dynamic = 'force-dynamic';

/** `GET /api/rule-sets/:id` (`ruleSet:read`): the YAML, version, monitors using it and current warnings. */
export async function GET(req: Request, ctx: RouteContext<'/api/rule-sets/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'ruleSet:read', await ruleSetScope((await ctx.params).id));
    return NextResponse.json(await getRuleSet(scope.ruleSetId));
  });
}

/** `PUT /api/rule-sets/:id` (`ruleSet:update`): a changed YAML writes a new version; past runs keep theirs (§6.7). */
export async function PUT(req: Request, ctx: RouteContext<'/api/rule-sets/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'ruleSet:update', await ruleSetScope((await ctx.params).id));
    const json = await readJson(req, MAX_RULE_SET_BYTES + 16 * 1024);
    if (!json.ok) return json.response;
    const parsed = ruleSetUpdateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await updateRuleSet(scope, parsed.data, auditCtx(actor, req)));
  });
}

/** `DELETE /api/rule-sets/:id` (`ruleSet:delete`): 204; 409 RULE_SET_IN_USE while monitors use it (§4.2). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/rule-sets/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'ruleSet:delete', await ruleSetScope((await ctx.params).id));
    await deleteRuleSet(scope, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
