import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { createFlowDefinition, listFlowsForPanel } from '@/lib/repos/flows';
import { authorize, projectScope } from '@/lib/repos/scope';
import { flowCreateSchema, MAX_FLOW_YAML_BYTES } from '@/lib/validation/flow';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/flows` (`flow:read`): id, label, stages, version, monitors using each (FH §7, §9). */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/flows'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:read', await projectScope((await ctx.params).id));
    return NextResponse.json({ flows: await listFlowsForPanel(scope.projectId) });
  });
}

/**
 * `POST /api/projects/:id/flows` (`flow:edit`): `{ yaml, changeNote? }` → 201 `{ id, name, version, warnings }`.
 * The name is the YAML `flow` id. 422 with the YAML errors; 409 FLOW_NAME_TAKEN or NOT_PARALLEL_PROJECT.
 */
export async function POST(req: Request, ctx: RouteContext<'/api/projects/[id]/flows'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:edit', await projectScope((await ctx.params).id));
    const json = await readJson(req, MAX_FLOW_YAML_BYTES + 16 * 1024);
    if (!json.ok) return json.response;
    const parsed = flowCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createFlowDefinition(scope, parsed.data, auditCtx(actor, req)), { status: 201 });
  });
}
