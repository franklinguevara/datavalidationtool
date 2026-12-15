import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { projectTimezone } from '@/lib/repos/projects';
import { getReadiness, updateReadinessConfig } from '@/lib/repos/readiness';
import { authorize, projectScope } from '@/lib/repos/scope';
import { MAX_READINESS_YAML_BYTES, readinessPutSchema } from '@/lib/validation/flow';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/readiness?flow=` (`flow:read`, FH §6.2): criteria, and their result per group now. */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/readiness'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:read', await projectScope((await ctx.params).id));
    const flow = new URL(req.url).searchParams.get('flow')?.slice(0, 63) || undefined;
    return NextResponse.json(await getReadiness(scope.projectId, flow, new Date(), await projectTimezone(scope.projectId)));
  });
}

/** `PUT /api/projects/:id/readiness` (`flow:edit`): `{ yaml }` sets the criteria; `{ yaml: null }` restores the default. */
export async function PUT(req: Request, ctx: RouteContext<'/api/projects/[id]/readiness'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:edit', await projectScope((await ctx.params).id));
    const json = await readJson(req, MAX_READINESS_YAML_BYTES + 1024);
    if (!json.ok) return json.response;
    const parsed = readinessPutSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await updateReadinessConfig(scope, parsed.data.yaml, auditCtx(actor, req)));
  });
}
