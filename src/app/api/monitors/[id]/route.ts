import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { can } from '@/lib/authz/can';
import { auditCtx } from '@/lib/repos/audit';
import { deleteMonitor, getMonitor, updateMonitor } from '@/lib/repos/monitors';
import { authorize, monitorScope } from '@/lib/repos/scope';
import { monitorInputSchema } from '@/lib/validation/monitor';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/monitors/:id` (`monitor:read`). Report Readers see the monitor but not SQL (MR §0.3): the
 * freshness queries are left out unless the caller can read query sets.
 */
export async function GET(req: Request, ctx: RouteContext<'/api/monitors/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'monitor:read', await monitorScope((await ctx.params).id));
    const m = await getMonitor(scope.monitorId);
    if (!m) return apiError(404, 'NOT_FOUND', 'Not found');
    const f = m.freshnessConfig as { sourceSql?: string | null; targetSql?: string | null } | null;
    const freshnessConfig = f && !can(actor, 'querySet:read', scope) ? { ...f, sourceSql: f.sourceSql ? '(hidden)' : null, targetSql: f.targetSql ? '(hidden)' : null } : f;
    return NextResponse.json({ ...m, freshnessConfig });
  });
}

/** `PUT /api/monitors/:id` (`monitor:update`): the whole monitor, validated (MR §2.6). */
export async function PUT(req: Request, ctx: RouteContext<'/api/monitors/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'monitor:update', await monitorScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = monitorInputSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await updateMonitor(scope, parsed.data, auditCtx(actor, req)));
  });
}

/** `DELETE /api/monitors/:id` (`monitor:delete`): 204; 409 while it runs. Its runs stay in the project. */
export async function DELETE(req: Request, ctx: RouteContext<'/api/monitors/[id]'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'monitor:delete', await monitorScope((await ctx.params).id));
    await deleteMonitor(scope, auditCtx(actor, req));
    return new Response(null, { status: 204 });
  });
}
