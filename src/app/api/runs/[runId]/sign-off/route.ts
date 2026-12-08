import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { revokeSignOff, signOffRun } from '@/lib/repos/reports';
import { authorize, runScope } from '@/lib/repos/scope';
import { signOffSchema } from '@/lib/validation/reports';

/** `POST /api/runs/:runId/sign-off` (`report:signOff`): `{ note, confirmOpenDefects? }`. */
export async function POST(req: Request, ctx: RouteContext<'/api/runs/[runId]/sign-off'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'report:signOff', await runScope((await ctx.params).runId));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = signOffSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await signOffRun(scope, parsed.data.note, parsed.data.confirmOpenDefects, auditCtx(actor, req));
    return NextResponse.json({ ok: true }, { status: 201 });
  });
}

/** `DELETE /api/runs/:runId/sign-off` (`report:signOff`; the signer or a BU Owner/Admin). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/runs/[runId]/sign-off'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'report:signOff', await runScope((await ctx.params).runId));
    await revokeSignOff(actor, scope, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
