import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { transferOwner } from '@/lib/repos/bus';
import { authorize, buScopeById } from '@/lib/repos/scope';
import { resolvePerson } from '@/lib/repos/users';
import { ownerTransferSchema } from '@/lib/validation/members';

/** `POST /api/bus/:id/owner` (`bu:assignOwner`): `{ entraOid | userId, previousOwner: 'ADMIN' | 'REMOVE' }`. */
export async function POST(req: Request, ctx: RouteContext<'/api/bus/[id]/owner'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'bu:assignOwner', await buScopeById((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = ownerTransferSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await transferOwner(actor, scope.buId, await resolvePerson(parsed.data), parsed.data.previousOwner, auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}
