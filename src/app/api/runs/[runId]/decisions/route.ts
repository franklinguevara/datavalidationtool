import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { requestSuggestionRefresh } from '@/lib/jobs/suggestions';
import { auditCtx } from '@/lib/repos/audit';
import { decideTiers } from '@/lib/repos/decisions';
import { authorize, runScope } from '@/lib/repos/scope';
import { decisionSchema } from '@/lib/validation/decisions';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/runs/:runId/decisions` (`defect:setTier`, MR §8, §13): `{ defectIds | samePatternOf, toTier, reason }`.
 * The author is the signed-in user. Rule suggestions are refreshed afterwards (§9.3).
 */
export async function POST(req: Request, ctx: RouteContext<'/api/runs/[runId]/decisions'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'defect:setTier', await runScope((await ctx.params).runId));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = decisionSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const outcome = await decideTiers(scope, parsed.data, auditCtx(actor, req));
    if (outcome.changed) await requestSuggestionRefresh(scope.projectId);
    return NextResponse.json(outcome);
  });
}
