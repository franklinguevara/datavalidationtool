import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { createMonitor, listMonitors } from '@/lib/repos/monitors';
import { authorize, projectScope } from '@/lib/repos/scope';
import { monitorInputSchema } from '@/lib/validation/monitor';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/monitors` (`monitor:read`): monitors with their latest run (MR §13). */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/monitors'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'monitor:read', await projectScope((await ctx.params).id));
    return NextResponse.json({ monitors: await listMonitors(scope.projectId) });
  });
}

/** `POST /api/projects/:id/monitors` (`monitor:create`): 201 `{ id, warnings }`; 400 with every §2.6 error. */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/monitors'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'monitor:create', await projectScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = monitorInputSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createMonitor(scope, parsed.data, auditCtx(actor, req)), { status: 201 });
  });
}
