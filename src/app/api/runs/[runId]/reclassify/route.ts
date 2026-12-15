import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { reclassifyRun } from '@/lib/repos/rule-sets';
import { authorize, runScope } from '@/lib/repos/scope';
import { reclassifySchema } from '@/lib/validation/rule-set';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/runs/:runId/reclassify` (`defect:setTier`, §6.7 "Apply current rules to this run"):
 * `{ dryRun? }`. The run's monitor's current rule set version re-classifies its stored differences; with
 * `dryRun: true` only the report (tier counts before → after, up to 50 changes). Audited `run.reclassified`.
 */
export async function POST(req: Request, ctx: RouteContext<'/api/runs/[runId]/reclassify'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'defect:setTier', await runScope((await ctx.params).runId));
    const json = await readJson(req, undefined, { allowEmpty: true });
    if (!json.ok) return json.response;
    const parsed = reclassifySchema.safeParse(json.body ?? {});
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await reclassifyRun(scope, parsed.data.dryRun, auditCtx(actor, req)));
  });
}
