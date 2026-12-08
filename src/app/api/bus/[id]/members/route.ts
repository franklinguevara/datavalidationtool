import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { addMember, listMembers } from '@/lib/repos/members';
import { authorize, buScopeById } from '@/lib/repos/scope';
import { resolvePerson } from '@/lib/repos/users';
import { memberAddSchema } from '@/lib/validation/members';

/** `GET /api/bus/:id/members` (`member:read`). */
export async function GET(req: Request, ctx: RouteContext<'/api/bus/[id]/members'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'member:read', await buScopeById((await ctx.params).id));
    return NextResponse.json(await listMembers(scope.buId));
  });
}

/** `POST /api/bus/:id/members` (`member:add`): `{ entraOid | userId, role, projectIds? }`; P2 §1.4 enforced in the repo. */
export async function POST(req: Request, ctx: RouteContext<'/api/bus/[id]/members'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'member:add', await buScopeById((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = memberAddSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const r = await addMember(actor, scope.buId, await resolvePerson(parsed.data), parsed.data.role, parsed.data.projectIds, auditCtx(actor, req));
    return NextResponse.json(r, { status: r.created ? 201 : 200 });
  });
}
