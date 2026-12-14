import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { dryRunRuleSet } from '@/lib/repos/rule-sets';
import { authorize, ruleSetScope } from '@/lib/repos/scope';
import { MAX_RULE_SET_BYTES, ruleSetDryRunSchema } from '@/lib/validation/rule-set';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/rule-sets/:id/dry-run` (`ruleSet:update`, §6.7): `{ yaml, runId }` re-classifies a run's stored
 * differences with the unsaved YAML. Nothing changes; tier counts before → after and up to 50 changed
 * differences. The run must belong to the rule set's project (404 otherwise).
 */
export async function POST(req: Request, ctx: RouteContext<'/api/rule-sets/[id]/dry-run'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'ruleSet:update', await ruleSetScope((await ctx.params).id));
    const json = await readJson(req, MAX_RULE_SET_BYTES + 16 * 1024);
    if (!json.ok) return json.response;
    const parsed = ruleSetDryRunSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await dryRunRuleSet(scope, parsed.data.yaml, parsed.data.runId, auditCtx(actor, req)));
  });
}
