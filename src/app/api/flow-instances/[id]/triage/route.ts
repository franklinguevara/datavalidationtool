import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, flowInstanceScope } from '@/lib/repos/scope';
import { updateTriage } from '@/lib/repos/triage';
import { triagePatchSchema } from '@/lib/validation/flow';

export const dynamic = 'force-dynamic';

/**
 * `PATCH /api/flow-instances/:id/triage` (`triage:update`, FH §6.1): owner, status, cause, notes; `reason` to accept.
 * 409 NO_TRIAGE, TRIAGE_CLOSED, NOT_RESOLVABLE (no run has shown the order fixed), ALREADY_ACCEPTED.
 */
export async function PATCH(req: Request, ctx: RouteContext<'/api/flow-instances/[id]/triage'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'triage:update', await flowInstanceScope((await ctx.params).id));
    const json = await readJson(req, 16 * 1024);
    if (!json.ok) return json.response;
    const parsed = triagePatchSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await updateTriage(scope, parsed.data, auditCtx(actor, req)));
  });
}
