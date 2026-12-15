import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { createConnection, listConnections } from '@/lib/repos/connections';
import { authorize, projectScope } from '@/lib/repos/scope';
import { workspaceConnectionSchema } from '@/lib/validation/connection';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/connections` (`connection:readSummary`): no secrets, with the monitors using each (MR §12.2). */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/connections'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'connection:readSummary', await projectScope((await ctx.params).id));
    return NextResponse.json({ connections: await listConnections(scope.projectId) });
  });
}

/** `POST /api/projects/:id/connections` (`connection:create`): 201 `{ id }`; 409 on a taken name. */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/connections'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'connection:create', await projectScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = workspaceConnectionSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createConnection(scope, parsed.data, auditCtx(actor, req)), { status: 201 });
  });
}
