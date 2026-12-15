import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, ruleSetScope, suggestionScope } from '@/lib/repos/scope';
import { acceptSuggestion } from '@/lib/repos/suggestions';
import { suggestionAcceptSchema } from '@/lib/validation/decisions';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/suggestions/:id/accept` (`suggestion:review`, and `ruleSet:update` on the chosen rule set; MR §9.4):
 * `{ ruleSetId, yaml?, position?, changeNote? }`. Adds the rule, validates the rule set and writes its next
 * version; 422 with the YAML errors. The rule set must belong to the suggestion's project (404 otherwise).
 */
export async function POST(req: Request, ctx: RouteContext<'/api/suggestions/[id]/accept'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'suggestion:review', await suggestionScope((await ctx.params).id));
    const json = await readJson(req, 64 * 1024);
    if (!json.ok) return json.response;
    const parsed = suggestionAcceptSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const rs = await ruleSetScope(parsed.data.ruleSetId);
    const target = authorize(actor, 'ruleSet:update', rs && rs.projectId === scope.projectId ? rs : null);
    return NextResponse.json(await acceptSuggestion(scope, target, parsed.data, auditCtx(actor, req)));
  });
}
