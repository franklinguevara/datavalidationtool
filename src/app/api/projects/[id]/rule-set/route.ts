import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { getRuleSet, saveRuleSet } from '@/lib/repos/rule-set';
import { authorize, projectScope } from '@/lib/repos/scope';
import { ruleSetPutSchema } from '@/lib/validation/rule-set';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/rule-set` (`ruleSet:read`): the YAML, never for Report Readers. */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/rule-set'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'ruleSet:read', await projectScope((await ctx.params).id));
    return NextResponse.json(await getRuleSet(scope.projectId));
  });
}

/** `PUT /api/projects/:id/rule-set` (`project:update`): save, or remove with empty `yaml`. */
export async function PUT(req: Request, ctx: RouteContext<'/api/projects/[id]/rule-set'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'project:update', await projectScope((await ctx.params).id));
    const json = await readJson(req); // the schema caps the YAML at MAX_RULE_SET_BYTES
    if (!json.ok) return json.response;
    const parsed = ruleSetPutSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await saveRuleSet(scope, parsed.data.yaml, auditCtx(actor, req)));
  });
}
