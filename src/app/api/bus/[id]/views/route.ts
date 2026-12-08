import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, buScopeById } from '@/lib/repos/scope';
import { createView, listViews } from '@/lib/repos/views';
import { viewCreateSchema } from '@/lib/validation/views';

/** `GET /api/bus/:id/views` (`view:read`): shared views plus the actor's private ones. */
export async function GET(req: Request, ctx: RouteContext<'/api/bus/[id]/views'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'view:read', await buScopeById((await ctx.params).id));
    return NextResponse.json({ views: await listViews(scope.buId, actor.user?.id ?? null) });
  });
}

/** `POST /api/bus/:id/views` (`view:create`). */
export async function POST(req: Request, ctx: RouteContext<'/api/bus/[id]/views'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'view:create', await buScopeById((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = viewCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createView(scope, parsed.data, auditCtx(actor, req)), { status: 201 });
  });
}
