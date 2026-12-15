import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { deleteFlowDefinition, getFlowDefinition, updateFlowDefinition } from '@/lib/repos/flows';
import { authorize, flowScope } from '@/lib/repos/scope';
import { flowUpdateSchema, MAX_FLOW_YAML_BYTES } from '@/lib/validation/flow';

export const dynamic = 'force-dynamic';

/** `GET /api/flows/:id` (`flow:read`): YAML, version, monitors using it, tracked orders, warnings (no SQL). */
export async function GET(req: Request, ctx: RouteContext<'/api/flows/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:read', await flowScope((await ctx.params).id));
    return NextResponse.json(await getFlowDefinition(scope.flowDefinitionId));
  });
}

/** `PUT /api/flows/:id` (`flow:edit`): `{ yaml, changeNote? }` writes a new version; monitors use it from their next run. */
export async function PUT(req: Request, ctx: RouteContext<'/api/flows/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:edit', await flowScope((await ctx.params).id));
    const json = await readJson(req, MAX_FLOW_YAML_BYTES + 16 * 1024);
    if (!json.ok) return json.response;
    const parsed = flowUpdateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await updateFlowDefinition(scope, scope.flowDefinitionId, parsed.data, auditCtx(actor, req)));
  });
}

/** `DELETE /api/flows/:id` (`flow:edit`): 204; 409 FLOW_IN_USE (monitors) or FLOW_TRACKS_INSTANCES (orders). */
export async function DELETE(req: Request, ctx: RouteContext<'/api/flows/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:edit', await flowScope((await ctx.params).id));
    await deleteFlowDefinition(scope, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
